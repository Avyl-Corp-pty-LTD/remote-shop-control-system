import { expect, test, type BrowserContext, type Page } from '@playwright/test';

type E2EBridge = Record<string, (...args: unknown[]) => unknown>;

async function bridgeCall<T>(page: Page, method: string, ...args: unknown[]): Promise<T> {
  return page.evaluate(
    async ({ callName, callArgs }) => {
      const bridge = (window as Window & { __avylE2E?: E2EBridge }).__avylE2E;
      if (!bridge) throw new Error('Production AVYL E2E bridge is unavailable.');
      return (await bridge[callName]!(...callArgs)) as T;
    },
    { callName: method, callArgs: args },
  );
}

async function openPair(page: Page, context: BrowserContext) {
  const second = await context.newPage();
  await Promise.all([page.goto('/'), second.goto('/')]);
  await Promise.all(
    [page, second].map((tab) =>
      tab.waitForFunction(() => Boolean((window as Window & { __avylE2E?: unknown }).__avylE2E)),
    ),
  );
  await Promise.all([page, second].map((tab) => bridgeCall(tab, 'ready')));
  return second;
}

async function seedPair(page: Page, second: Page) {
  const authority = await bridgeCall<Record<string, unknown>>(page, 'seedWorkerAuthority');
  await bridgeCall(second, 'adoptWorkerAuthority', authority);
  return authority;
}

async function holdProductionSyncLock(page: Page, authority: Record<string, unknown>) {
  await page.evaluate(async (ids) => {
    const key = `avyl:sync:${String(ids.shopId)}:${String(ids.deviceId)}`;
    const state = window as Window & { __releaseAvylLock?: () => void };
    let entered!: () => void;
    const ready = new Promise<void>((resolve) => (entered = resolve));
    void navigator.locks.request(key, { mode: 'exclusive', ifAvailable: true }, async (lock) => {
      if (!lock) throw new Error('Could not acquire the test-held advisory lock.');
      entered();
      await new Promise<void>((resolve) => (state.__releaseAvylLock = resolve));
    });
    await ready;
  }, authority);
}

async function releaseProductionSyncLock(page: Page) {
  await page.evaluate(() => {
    (window as Window & { __releaseAvylLock?: () => void }).__releaseAvylLock?.();
  });
}

async function installAuthVerificationRoute(context: BrowserContext) {
  await context.route('**/auth/v1/user*', async (route) => {
    const token = route
      .request()
      .headers()
      .authorization?.replace(/^Bearer\s+/u, '');
    let userId: string;
    try {
      userId = (
        JSON.parse(Buffer.from(token!.split('.')[1]!, 'base64url').toString('utf8')) as {
          sub: string;
        }
      ).sub;
    } catch {
      await route.fulfill({ status: 401, json: { message: 'Invalid test token' } });
      return;
    }
    await route.fulfill({
      status: 200,
      json: {
        id: userId,
        app_metadata: {},
        user_metadata: {},
        aud: 'authenticated',
        role: 'authenticated',
        created_at: '2026-01-01T00:00:00Z',
      },
    });
  });
}

function tokenUserId(request: { headers(): Record<string, string> }): string | null {
  try {
    const token = request.headers().authorization?.replace(/^Bearer\s+/u, '');
    return (
      JSON.parse(Buffer.from(token!.split('.')[1]!, 'base64url').toString('utf8')) as {
        sub: string;
      }
    ).sub;
  } catch {
    return null;
  }
}

async function installCoordinatedStartupRoutes(
  context: BrowserContext,
  identity?: { userId: string; shopId: string; membershipId: string },
) {
  const userId = identity?.userId ?? crypto.randomUUID();
  const shopId = identity?.shopId ?? crypto.randomUUID();
  const membershipId = identity?.membershipId ?? crypto.randomUUID();
  let membershipCount = 0;
  let enrollmentCount = 0;
  let pullCount = 0;
  let enterFirstPull!: () => void;
  let releaseFirstPull!: () => void;
  let enterSecondPull!: () => void;
  let releaseSecondPull!: () => void;
  let firstPullEntered = false;
  const firstPullGate = new Promise<void>((resolve) => (releaseFirstPull = resolve));
  const secondPullGate = new Promise<void>((resolve) => (releaseSecondPull = resolve));
  const enteredPromise = new Promise<void>((resolve) => (enterFirstPull = resolve));
  const secondEnteredPromise = new Promise<void>((resolve) => (enterSecondPull = resolve));
  await context.route('**/rest/v1/shop_memberships*', async (route) => {
    membershipCount++;
    const requestUser = tokenUserId(route.request());
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(
        requestUser === userId
          ? [
              {
                id: membershipId,
                user_id: userId,
                shop_id: shopId,
                role: 'worker',
                revoked_at: null,
                shops: { name: 'E2E Coordinated Shop' },
              },
            ]
          : [],
      ),
    });
  });
  await context.route('**/rest/v1/rpc/register_device_actor', async (route) => {
    enrollmentCount++;
    const requestUser = tokenUserId(route.request());
    const body = route.request().postDataJSON() as {
      p_shop_id?: string;
      p_device_id?: string;
    };
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        kind: 'device_actor',
        shopId: body.p_shop_id,
        deviceId: body.p_device_id,
        actorId: requestUser,
        membershipId,
        firstSeenAt: new Date().toISOString(),
        replayed: false,
      }),
    });
  });
  await context.route('**/rest/v1/rpc/worker_sync_snapshot_v2', async (route) => {
    pullCount++;
    if (pullCount === 1) {
      firstPullEntered = true;
      enterFirstPull();
      await firstPullGate;
    } else if (pullCount === 2) {
      enterSecondPull();
      await secondPullGate;
    }
    const body = route.request().postDataJSON() as { p_shop_id?: string };
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        shop_id: body.p_shop_id,
        snapshot_version: 2,
        catalogue: [],
        projection_product_references: [],
        sessions: [],
        inventory: { balances: [], movements: [], initialization: [] },
        cash: { position: null, movements: [] },
      }),
    });
  });
  return {
    userId,
    shopId,
    get membershipCount() {
      return membershipCount;
    },
    get enrollmentCount() {
      return enrollmentCount;
    },
    get pullCount() {
      return pullCount;
    },
    get firstPullEntered() {
      return firstPullEntered;
    },
    waitForFirstPull: () => enteredPromise,
    waitForSecondPull: () => secondEnteredPromise,
    releaseFirstPull: () => releaseFirstPull(),
    releaseSecondPull: () => releaseSecondPull(),
  };
}

async function addWaitingUpdate(page: Page, second: Page) {
  await enableManualProductionStartup(page.context());
  await Promise.all([page.goto('/e2e-update/'), second.goto('/e2e-update/')]);
  await Promise.all(
    [page, second].map((tab) =>
      tab.waitForFunction(() => Boolean((window as Window & { __avylE2E?: unknown }).__avylE2E)),
    ),
  );
  for (const tab of [page, second]) {
    await bridgeCall(tab, 'ready');
    await bridgeCall(tab, 'requestStartup');
    await expect
      .poll(() => bridgeCall<{ state: string }>(tab, 'readStartupState'))
      .toMatchObject({ state: 'SIGNED_OUT' });
  }
  await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.register('/e2e-update/worker-v1.js', {
      scope: '/e2e-update/',
      updateViaCache: 'none',
    });
    await new Promise<void>((resolve, reject) => {
      if (registration.active) return resolve();
      const worker = registration.installing ?? registration.waiting;
      if (!worker) return reject(new Error('Fixture worker did not start installing.'));
      worker.addEventListener('statechange', () => {
        if (worker.state === 'activated') resolve();
        if (worker.state === 'redundant') reject(new Error('Fixture worker became redundant.'));
      });
    });
  });
  await Promise.all([page.goto('/e2e-update/'), second.goto('/e2e-update/')]);
  await Promise.all(
    [page, second].map((tab) =>
      tab.waitForFunction(() => Boolean((window as Window & { __avylE2E?: unknown }).__avylE2E)),
    ),
  );
  for (const tab of [page, second]) {
    await bridgeCall(tab, 'ready');
    await bridgeCall(tab, 'requestStartup');
    await expect
      .poll(() => bridgeCall<{ state: string }>(tab, 'readStartupState'))
      .toMatchObject({ state: 'SIGNED_OUT' });
  }
  await page.evaluate(async () => {
    await navigator.serviceWorker.register('/e2e-update/worker-v2.js', {
      scope: '/e2e-update/',
      updateViaCache: 'none',
    });
  });
  await expect
    .poll(() =>
      page.evaluate(
        async () =>
          (await navigator.serviceWorker.getRegistration('/e2e-update/'))?.waiting?.scriptURL ?? '',
      ),
    )
    .toContain('worker-v2.js');
  await expect(page.getByRole('button', { name: 'Restart to update' })).toBeVisible();
}

async function enableManualProductionStartup(context: BrowserContext) {
  await context.addInitScript(() => {
    (window as Window & { __avylE2E_MANUAL_STARTUP__?: boolean }).__avylE2E_MANUAL_STARTUP__ = true;
  });
}

test('two tabs use the production Dexie v8 repository for concurrent enqueue allocation', async ({
  page,
  context,
}) => {
  const second = await openPair(page, context);
  await seedPair(page, second);
  const [firstRow, secondRow] = await Promise.all([
    bridgeCall<{ localSequence: number }>(page, 'enqueueSale'),
    bridgeCall<{ localSequence: number }>(second, 'enqueueSale'),
  ]);
  expect([firstRow.localSequence, secondRow.localSequence].sort()).toEqual([1, 2]);
  expect(await bridgeCall<Array<unknown>>(second, 'readOutbox')).toHaveLength(2);
});

test('two production lane claims serialize without Web Locks and keep the next row behind the head', async ({
  page,
  context,
}) => {
  const second = await openPair(page, context);
  await seedPair(page, second);
  await Promise.all([bridgeCall(page, 'enqueueSale'), bridgeCall(second, 'enqueueSale')]);
  const claims = await Promise.all([
    bridgeCall<{ kind: string }>(page, 'claimHead'),
    bridgeCall<{ kind: string }>(second, 'claimHead'),
  ]);
  expect(claims.map((claim) => claim.kind).sort()).toEqual(['claimed', 'leased']);
  expect(
    await bridgeCall<Array<{ localSequence: number; deliveryState: string }>>(page, 'readOutbox'),
  ).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ localSequence: 1, deliveryState: 'LEASED' }),
      expect.objectContaining({ localSequence: 2, deliveryState: 'QUEUED' }),
    ]),
  );
});

test('a frozen advisory Web Lock holder cannot block production lane recovery and transport', async ({
  page,
  context,
}) => {
  const second = await openPair(page, context);
  const authority = await seedPair(page, second);
  await bridgeCall(page, 'enqueueSale');
  const firstClaim = await bridgeCall<{ kind: string }>(page, 'claimHead', 75);
  expect(firstClaim.kind).toBe('claimed');
  await holdProductionSyncLock(page, authority);
  await page.waitForTimeout(100);
  const progressed = await bridgeCall<{
    result: { processed: number; blockReason: string };
    submitted: number;
  }>(second, 'requestProductionSync');
  expect(progressed).toMatchObject({
    submitted: 1,
    result: { processed: 1, blockReason: 'empty' },
  });
  expect(
    await bridgeCall<Array<{ deliveryState: string; attemptCount: number }>>(second, 'readOutbox'),
  ).toEqual([expect.objectContaining({ deliveryState: 'DELIVERED', attemptCount: 2 })]);
  const replay = await bridgeCall<{ submitted: number }>(second, 'requestProductionSync');
  expect(replay.submitted).toBe(0);
  await releaseProductionSyncLock(page);
});

test('auth-js account A to B transition is observed cross-tab and stale production writes fail', async ({
  page,
  context,
}) => {
  await installAuthVerificationRoute(context);
  const second = await openPair(page, context);
  const authority = await seedPair(page, second);
  await bridgeCall(page, 'setSupabaseIdentity', authority.userId);
  await expect
    .poll(() =>
      bridgeCall<{ context?: { userId?: string } }>(second, 'readAuthContext').then(
        (value) => value.context?.userId,
      ),
    )
    .toBe(authority.userId);
  await bridgeCall(page, 'enqueueSale');
  const startupRunsBeforeSwitch = await bridgeCall<number>(second, 'readStartupRunCount');
  const actorB = crypto.randomUUID();
  await bridgeCall(page, 'setSupabaseIdentity', actorB);
  await expect
    .poll(() =>
      bridgeCall<{ capabilities: { canCreateOfflineOperation: boolean } }>(
        second,
        'readStartupState',
      ),
    )
    .toMatchObject({ capabilities: { canCreateOfflineOperation: false } });
  const staleEnqueue = await page.evaluate(async (userId) => {
    try {
      await (window as Window & { __avylE2E: E2EBridge }).__avylE2E.enqueueSale({ userId });
      return { allowed: true };
    } catch (error) {
      const value = error as { name?: string; code?: string };
      return { allowed: false, name: value.name, code: value.code };
    }
  }, authority.userId);
  expect(staleEnqueue.allowed).toBe(false);
  expect((await bridgeCall<{ kind: string }>(page, 'claimHead')).kind).toBe('unsupported');
  await page.waitForTimeout(250);
  expect(await bridgeCall<number>(second, 'readStartupRunCount')).toBeLessThanOrEqual(
    startupRunsBeforeSwitch + 2,
  );
});

test('a stale Owner tab clears sensitive query state after a silent Worker switch', async ({
  page,
  context,
}) => {
  await enableManualProductionStartup(context);
  await context.addInitScript(() => {
    class LostBroadcastChannel {
      constructor(readonly name: string) {}
      onmessage: ((event: MessageEvent) => void) | null = null;
      addEventListener() {}
      removeEventListener() {}
      postMessage() {}
      close() {}
    }
    Object.defineProperty(window, 'BroadcastChannel', {
      configurable: true,
      value: LostBroadcastChannel,
    });
  });
  const second = await openPair(page, context);
  const owner = await bridgeCall<{
    userId: string;
    shopId: string;
    membershipId: string;
    deviceId: string;
    sessionId: string;
    productId: string;
    authGeneration: number;
    role: 'owner';
  }>(page, 'seedOwnerAuthority');
  await bridgeCall(second, 'adoptWorkerAuthority', owner);
  await bridgeCall(page, 'seedSensitiveQueryForTest');
  expect(await bridgeCall(page, 'readSensitiveQueryForTest')).toBe('OWNER_PRIVATE_SENTINEL');

  await bridgeCall(second, 'seedWorkerAuthority', true, false, {
    userId: crypto.randomUUID(),
    shopId: owner.shopId,
    deviceId: owner.deviceId,
  });
  await expect
    .poll(() => bridgeCall(page, 'readSensitiveQueryForTest'), { timeout: 20_000 })
    .toBeNull();
  await expect
    .poll(() =>
      bridgeCall<{ account?: { role?: string } | null }>(page, 'readStartupState').then(
        (state) => state.account?.role ?? null,
      ),
    )
    .toBeNull();
  await expect(page.locator('body')).not.toContainText('OWNER_PRIVATE_SENTINEL');
});

test('production sign-out persists first, broadcasts, and denies stale enqueue in the other tab', async ({
  page,
  context,
}) => {
  await installAuthVerificationRoute(context);
  const second = await openPair(page, context);
  const authority = await seedPair(page, second);
  await bridgeCall(page, 'setSupabaseIdentity', authority.userId);
  await bridgeCall(page, 'enqueueSale');
  await bridgeCall(page, 'setSupabaseIdentity', null);
  await expect
    .poll(() => bridgeCall<{ state: string }>(second, 'readStartupState'))
    .toMatchObject({ state: 'SIGNED_OUT' });
  const auth = await bridgeCall<{ kind: string; context?: { status: string } }>(
    second,
    'readAuthContext',
  );
  expect(auth).toMatchObject({ kind: 'valid', context: { status: 'signed_out' } });
  const staleEnqueue = await page.evaluate(async (userId) => {
    try {
      await (window as Window & { __avylE2E: E2EBridge }).__avylE2E.enqueueSale({ userId });
      return true;
    } catch {
      return false;
    }
  }, authority.userId);
  expect(staleEnqueue).toBe(false);
});

test('production projection refresh broadcasts a commit and the other tab rereads its Dexie snapshot', async ({
  page,
  context,
}) => {
  const second = await openPair(page, context);
  await seedPair(page, second);
  const projectionChanged = second.evaluate(
    () =>
      new Promise<void>((resolve) =>
        window.addEventListener('avyl:projection-changed', () => resolve(), { once: true }),
      ),
  );
  await bridgeCall(page, 'requestProductionProjectionRefresh', 'closed');
  await projectionChanged;
  const snapshot = await bridgeCall<{ sessions: unknown[]; shopId: string }>(
    second,
    'readProjection',
  );
  expect(snapshot.sessions).toEqual([]);
  expect(snapshot.shopId).toBeTruthy();
});

test('durable pull lease permits one remote snapshot dispatch across two production tabs', async ({
  page,
  context,
}) => {
  const second = await openPair(page, context);
  await seedPair(page, second);
  const pendingPull = bridgeCall(page, 'requestProductionProjectionRefresh', 'closed', true);
  await expect.poll(() => bridgeCall<number>(page, 'readProductionPullCount')).toBe(1);
  const competingPull = await second.evaluate(async () => {
    try {
      await (
        window as Window & { __avylE2E: E2EBridge }
      ).__avylE2E.requestProductionProjectionRefresh('active');
      return { code: 'unexpected_commit' };
    } catch (error) {
      return { code: (error as { code?: string }).code ?? 'unknown' };
    }
  });
  expect(competingPull.code).toBe('coordinated_elsewhere');
  expect(await bridgeCall<number>(second, 'readProductionPullCount')).toBe(1);
  await bridgeCall(page, 'releaseHeldProductionPull');
  await pendingPull;
  expect(await bridgeCall<number>(page, 'readProductionPullCount')).toBe(1);
  expect(await bridgeCall<{ sessions: unknown[] }>(second, 'readProjection')).toMatchObject({
    sessions: [],
  });
});

test('two first-start tabs share one remote pull and the coordinated tab reaches ready automatically', async ({
  page,
  context,
}) => {
  await enableManualProductionStartup(context);
  await installAuthVerificationRoute(context);
  const server = await installCoordinatedStartupRoutes(context);
  const second = await openPair(page, context);
  expect(await bridgeCall<number>(page, 'readSnapshotCount')).toBe(0);
  await bridgeCall(page, 'setSupabaseIdentity', server.userId);
  await expect
    .poll(() =>
      bridgeCall<{ context?: { userId?: string } }>(second, 'readAuthContext').then(
        (value) => value.context?.userId,
      ),
    )
    .toBe(server.userId);
  await page.waitForTimeout(250);
  expect(await bridgeCall<number>(page, 'readStartupRunCount')).toBe(0);
  expect(await bridgeCall<number>(second, 'readStartupRunCount')).toBe(0);

  const firstStartup = bridgeCall(page, 'requestStartup');
  await server.waitForFirstPull();
  const secondStartup = bridgeCall(second, 'requestStartup');
  await expect.poll(() => server.membershipCount).toBeGreaterThanOrEqual(2);
  await expect.poll(() => server.enrollmentCount).toBeGreaterThanOrEqual(2);
  // Let the second production startup reach refreshAndRebase while the first
  // response remains held behind the durable shop pull lease.
  await page.waitForTimeout(500);
  expect(server.pullCount).toBe(1);
  expect(await bridgeCall<number>(second, 'readSnapshotCount')).toBe(0);
  expect(await bridgeCall<{ state: string }>(second, 'readStartupState')).not.toMatchObject({
    state: 'NEEDS_VERIFICATION',
  });
  await secondStartup;
  await expect
    .poll(
      () =>
        bridgeCall<{ state: string; diagnostic?: string; pullResult?: string }>(
          second,
          'readStartupState',
        ),
      {
        timeout: 10_000,
      },
    )
    .toMatchObject({
      state: 'MEMBERSHIP_LOADING',
      pullResult: 'coordinated_elsewhere',
      diagnostic: 'pull_coordinating',
    });

  server.releaseFirstPull();
  await firstStartup;
  await expect
    .poll(() => bridgeCall<{ state: string }>(page, 'readStartupState'), { timeout: 10_000 })
    .toMatchObject({ state: 'ONLINE_READY' });
  await expect
    .poll(() => bridgeCall<{ state: string }>(second, 'readStartupState'), { timeout: 10_000 })
    .toMatchObject({ state: 'ONLINE_READY' });
  expect(await bridgeCall<{ pullResult?: string }>(second, 'readStartupState')).toMatchObject({
    pullResult: 'coordinated_elsewhere',
  });
  expect(server.pullCount).toBe(1);
  expect(await bridgeCall<number>(second, 'readSnapshotCount')).toBeGreaterThan(0);
});

test('a stale first-start pull waits for the reclaimed attempt and recovers by durable polling', async ({
  page,
  context,
}) => {
  await context.addInitScript(() => {
    (window as Window & { __avylE2E_MANUAL_STARTUP__?: boolean }).__avylE2E_MANUAL_STARTUP__ = true;
    const NativeChannel = globalThis.BroadcastChannel;
    class DropProjectionNotification extends NativeChannel {
      postMessage(message: unknown): void {
        if (
          message &&
          typeof message === 'object' &&
          (message as { event?: unknown }).event === 'PROJECTION_CHANGED'
        )
          return;
        super.postMessage(message);
      }
    }
    Object.defineProperty(globalThis, 'BroadcastChannel', {
      configurable: true,
      writable: true,
      value: DropProjectionNotification,
    });
  });
  await page.goto('/');
  await page.waitForFunction(() => Boolean((window as Window & { __avylE2E?: unknown }).__avylE2E));
  await bridgeCall(page, 'ready');
  const authority = await bridgeCall<{
    userId: string;
    shopId: string;
    membershipId: string;
  }>(page, 'seedWorkerAuthority', false, false);
  await installAuthVerificationRoute(context);
  const server = await installCoordinatedStartupRoutes(context, authority);
  const second = await context.newPage();
  await second.goto('/');
  await second.waitForFunction(() =>
    Boolean((window as Window & { __avylE2E?: unknown }).__avylE2E),
  );
  await bridgeCall(second, 'ready');
  await bridgeCall(page, 'setSupabaseIdentity', authority.userId);
  await expect
    .poll(() =>
      bridgeCall<{ context?: { userId?: string } }>(second, 'readAuthContext').then(
        (value) => value.context?.userId,
      ),
    )
    .toBe(server.userId);

  const staleStartup = bridgeCall(page, 'requestStartup');
  await server.waitForFirstPull();
  expect(await bridgeCall<{ attempt: number }>(page, 'expirePullLeaseForTest')).toEqual({
    attempt: 1,
  });
  const reclaimingStartup = bridgeCall(second, 'requestStartup');
  await server.waitForSecondPull();
  await expect.poll(() => bridgeCall<number>(page, 'readPullAttemptForTest')).toBe(2);

  server.releaseFirstPull();
  await expect
    .poll(() => bridgeCall<{ state: string }>(page, 'readStartupState'))
    .not.toMatchObject({ state: 'NEEDS_VERIFICATION' });
  await page.waitForTimeout(250);
  expect(await bridgeCall<{ state: string }>(page, 'readStartupState')).toMatchObject({
    state: 'MEMBERSHIP_LOADING',
  });
  expect(await bridgeCall<number>(page, 'readSnapshotCount')).toBe(0);

  server.releaseSecondPull();
  await Promise.all([staleStartup, reclaimingStartup]);
  await expect
    .poll(() => bridgeCall<{ state: string; pullResult?: string }>(page, 'readStartupState'))
    .toMatchObject({ state: 'ONLINE_READY', pullResult: 'coordinated_elsewhere' });
  await expect
    .poll(() => bridgeCall<{ state: string }>(second, 'readStartupState'))
    .toMatchObject({ state: 'ONLINE_READY' });
  expect(await bridgeCall<number>(page, 'readStartupRunCount')).toBe(1);
  expect(await bridgeCall<number>(page, 'readSnapshotCount')).toBeGreaterThan(0);
  expect(server.pullCount).toBe(2);
});

test('coordinated first-start recovers from a missed projection notification by durable polling', async ({
  page,
  context,
}) => {
  await context.addInitScript(() => {
    (window as Window & { __avylE2E_MANUAL_STARTUP__?: boolean }).__avylE2E_MANUAL_STARTUP__ = true;
    const NativeChannel = globalThis.BroadcastChannel;
    class DropProjectionNotification extends NativeChannel {
      postMessage(message: unknown): void {
        if (
          message &&
          typeof message === 'object' &&
          (message as { event?: unknown }).event === 'PROJECTION_CHANGED'
        )
          return;
        super.postMessage(message);
      }
    }
    Object.defineProperty(globalThis, 'BroadcastChannel', {
      configurable: true,
      writable: true,
      value: DropProjectionNotification,
    });
  });
  await installAuthVerificationRoute(context);
  const server = await installCoordinatedStartupRoutes(context);
  const second = await openPair(page, context);
  expect(await bridgeCall<number>(page, 'readSnapshotCount')).toBe(0);
  await bridgeCall(page, 'setSupabaseIdentity', server.userId);
  await expect
    .poll(() =>
      bridgeCall<{ context?: { userId?: string } }>(second, 'readAuthContext').then(
        (value) => value.context?.userId,
      ),
    )
    .toBe(server.userId);
  await page.waitForTimeout(250);
  expect(await bridgeCall<number>(page, 'readStartupRunCount')).toBe(0);
  expect(await bridgeCall<number>(second, 'readStartupRunCount')).toBe(0);
  const firstStartup = bridgeCall(page, 'requestStartup');
  await server.waitForFirstPull();
  const secondStartup = bridgeCall(second, 'requestStartup');
  await expect.poll(() => server.membershipCount).toBeGreaterThanOrEqual(2);
  await expect.poll(() => server.enrollmentCount).toBeGreaterThanOrEqual(2);
  await page.waitForTimeout(500);
  expect(server.pullCount).toBe(1);

  server.releaseFirstPull();
  await Promise.all([firstStartup, secondStartup]);
  await expect
    .poll(() => bridgeCall<{ state: string }>(page, 'readStartupState'))
    .toMatchObject({ state: 'ONLINE_READY' });
  await expect
    .poll(() => bridgeCall<{ state: string; pullResult?: string }>(second, 'readStartupState'))
    .toMatchObject({ state: 'ONLINE_READY', pullResult: 'coordinated_elsewhere' });
  expect(server.pullCount).toBe(1);
  expect(await bridgeCall<number>(second, 'readSnapshotCount')).toBeGreaterThan(0);
});

test('unsupported coordination primitives fail closed through production startup, enqueue, and sync', async ({
  page,
  context,
}) => {
  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'locks', { configurable: true, value: undefined });
    Object.defineProperty(globalThis, 'BroadcastChannel', { configurable: true, value: undefined });
  });
  await page.goto('/');
  await page.waitForFunction(() => Boolean((window as Window & { __avylE2E?: unknown }).__avylE2E));
  await bridgeCall(page, 'ready');
  await bridgeCall(page, 'seedWorkerAuthority', false);
  await bridgeCall(page, 'requestStartup');
  await expect
    .poll(() => bridgeCall<{ state: string; diagnostic?: string }>(page, 'readStartupState'))
    .toMatchObject({ state: 'FATAL_STARTUP_ERROR', diagnostic: 'web_locks_unavailable' });
  const startup = await bridgeCall<{ state: string; diagnostic?: string }>(
    page,
    'readStartupState',
  );
  expect(startup).toMatchObject({
    state: 'FATAL_STARTUP_ERROR',
    diagnostic: 'web_locks_unavailable',
  });
  const denied = await page.evaluate(async () => {
    const bridge = (window as Window & { __avylE2E: E2EBridge }).__avylE2E;
    try {
      await bridge.enqueueSale();
      return { allowed: true };
    } catch (error) {
      const value = error as { diagnostic?: string; code?: string };
      return { allowed: false, diagnostic: value.diagnostic, code: value.code };
    }
  });
  expect(denied.allowed).toBe(false);
  const sync = await bridgeCall<{ result: { blockReason: string } }>(page, 'requestProductionSync');
  expect(sync.result.blockReason).toBe('unsupported_browser');
});

test('production lifecycle events reach coalesced runtime refresh without full startup', async ({
  page,
}) => {
  await page.clock.install();
  await page.goto('/');
  await page.waitForFunction(() => Boolean((window as Window & { __avylE2E?: unknown }).__avylE2E));
  await expect.poll(() => bridgeCall<number>(page, 'readStartupRunCount')).toBeGreaterThan(0);
  const sendBurst = async () =>
    page.evaluate(() => {
      window.dispatchEvent(new Event('focus'));
      window.dispatchEvent(new Event('offline'));
      window.dispatchEvent(new Event('online'));
      document.dispatchEvent(new Event('visibilitychange'));
    });
  // Warm the production listeners once, then drain both the trailing and
  // max-wait windows. Installing fake time before navigation also captures
  // browser-generated startup focus events instead of letting them leak into
  // the measured burst.
  await sendBurst();
  await page.clock.runFor(20_000);
  await page.clock.runFor(13_001);
  const initialRefreshes = await bridgeCall<number>(page, 'readRuntimeRefreshCount');
  const initialStartupRuns = await bridgeCall<number>(page, 'readStartupRunCount');
  await sendBurst();
  await page.clock.runFor(3_001);
  await expect
    .poll(() => bridgeCall<number>(page, 'readRuntimeRefreshCount'))
    .toBeGreaterThanOrEqual(initialRefreshes + 1);
  expect(await bridgeCall<number>(page, 'readStartupRunCount')).toBe(initialStartupRuns);

  for (let second = 0; second < 10; second++) {
    await sendBurst();
    await page.clock.fastForward(1_000);
  }
  await expect
    .poll(() => bridgeCall<number>(page, 'readRuntimeRefreshCount'))
    .toBeGreaterThanOrEqual(initialRefreshes + 2);
  await sendBurst();
  await page.clock.fastForward(3_000);
  await expect
    .poll(() => bridgeCall<number>(page, 'readRuntimeRefreshCount'))
    .toBeGreaterThanOrEqual(initialRefreshes + 3);
  expect(await bridgeCall<number>(page, 'readStartupRunCount')).toBe(initialStartupRuns);
});

test('production reload and durable lane recovery complete after a claimed operation lease expires', async ({
  page,
  context,
}) => {
  const second = await openPair(page, context);
  const authority = await seedPair(page, second);
  await bridgeCall(page, 'enqueueSale');
  expect((await bridgeCall<{ kind: string }>(page, 'claimHead', 1_000)).kind).toBe('claimed');
  await second.close();
  await page.reload();
  await page.waitForFunction(() => Boolean((window as Window & { __avylE2E?: unknown }).__avylE2E));
  await bridgeCall(page, 'ready');
  // The reloaded app clears the revoked session asynchronously; wait for that to settle.
  await expect
    .poll(() => bridgeCall<unknown>(page, 'readAuthContext'))
    .toMatchObject({
      kind: 'valid',
      context: { userId: null, status: 'signed_out', logoutIntent: 'none' },
    });
  await bridgeCall(page, 'requestStartup');
  await expect
    .poll(() => bridgeCall<{ state: string }>(page, 'readStartupState'))
    .toMatchObject({
      state: 'SIGNED_OUT',
    });
  await bridgeCall(page, 'restoreWorkerAuthority', authority);
  await page.waitForTimeout(1_100);
  const result = await bridgeCall<{
    result: { processed: number; blockReason: string };
    submitted: number;
  }>(page, 'requestProductionSync');
  expect(result, JSON.stringify(await bridgeCall(page, 'readPersistedAuthority'))).toMatchObject({
    submitted: 1,
    result: { processed: 1, blockReason: 'empty' },
  });
  expect(await bridgeCall<Array<{ deliveryState: string }>>(page, 'readOutbox')).toEqual([
    expect.objectContaining({ deliveryState: 'DELIVERED' }),
  ]);
});

test('a crash after the durable logout boundary never restores the old local session', async ({
  page,
}) => {
  await enableManualProductionStartup(page.context());
  await page.goto('/');
  await page.waitForFunction(() => Boolean((window as Window & { __avylE2E?: unknown }).__avylE2E));
  await bridgeCall(page, 'ready');
  await bridgeCall(page, 'seedWorkerAuthority');
  await bridgeCall(page, 'enqueueSale');
  await bridgeCall(page, 'beginCrashSafeLogoutForTest');
  await page.addInitScript(() => {
    localStorage.setItem('avyl-remote-shop-auth-v1', 'stale-session-material');
    (window as Window & { __avylAuthAtDocumentStart?: string | null }).__avylAuthAtDocumentStart =
      localStorage.getItem('avyl-remote-shop-auth-v1');
  });

  await page.reload();
  await page.waitForFunction(() => Boolean((window as Window & { __avylE2E?: unknown }).__avylE2E));
  await bridgeCall(page, 'ready');
  expect(
    await page.evaluate(
      () =>
        (window as Window & { __avylAuthAtDocumentStart?: string | null })
          .__avylAuthAtDocumentStart,
    ),
  ).toBe('stale-session-material');
  expect(await bridgeCall<unknown>(page, 'readAuthContext')).toMatchObject({
    kind: 'valid',
    context: { userId: null, status: 'signed_out', logoutIntent: 'complete' },
  });
  await bridgeCall(page, 'requestStartup');
  await expect
    .poll(() => bridgeCall<{ state: string }>(page, 'readStartupState'))
    .toMatchObject({ state: 'SIGNED_OUT' });
  expect(await bridgeCall<string | null>(page, 'readAuthStorageForTest')).toBeNull();
  expect(await bridgeCall<unknown>(page, 'readAuthContext')).toMatchObject({
    kind: 'valid',
    context: { userId: null, logoutIntent: 'complete' },
  });
  expect(await bridgeCall<Array<{ deliveryState: string }>>(page, 'readOutbox')).toEqual([
    expect.objectContaining({ deliveryState: 'QUEUED' }),
  ]);
});

test('real service worker waits, production UpdatePrompt activates it, and reload is safe with queued work', async ({
  page,
}) => {
  await page.goto('/e2e-update/');
  await page.waitForFunction(() => Boolean((window as Window & { __avylE2E?: unknown }).__avylE2E));
  await bridgeCall(page, 'requestStartup');
  await expect
    .poll(() => bridgeCall<{ state: string }>(page, 'readStartupState'))
    .toMatchObject({
      state: 'SIGNED_OUT',
    });
  const authority = await bridgeCall<Record<string, unknown>>(page, 'seedWorkerAuthority');
  await bridgeCall(page, 'enqueueSale');
  await bridgeCall(page, 'enqueueSale');
  await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.register('/e2e-update/worker-v1.js', {
      scope: '/e2e-update/',
      updateViaCache: 'none',
    });
    await new Promise<void>((resolve, reject) => {
      if (registration.active) return resolve();
      const worker = registration.installing ?? registration.waiting;
      if (!worker) return reject(new Error('Fixture worker did not start installing.'));
      worker.addEventListener('statechange', () => {
        if (worker.state === 'activated') resolve();
        if (worker.state === 'redundant') reject(new Error('Fixture worker became redundant.'));
      });
    });
  });
  await page.goto('/e2e-update/');
  await page.waitForFunction(() => Boolean((window as Window & { __avylE2E?: unknown }).__avylE2E));
  await bridgeCall(page, 'ready');
  await bridgeCall(page, 'requestStartup');
  await expect
    .poll(() => bridgeCall<{ state: string }>(page, 'readStartupState'))
    .toMatchObject({
      state: 'SIGNED_OUT',
    });
  await bridgeCall(page, 'restoreWorkerAuthority', authority);
  await expect
    .poll(() => page.evaluate(() => navigator.serviceWorker.controller?.scriptURL ?? ''))
    .toContain('worker-v1.js');
  // Preserve a second operation while the update is still only a candidate.
  await page.evaluate(async () => {
    await navigator.serviceWorker.register('/e2e-update/worker-v2.js', {
      scope: '/e2e-update/',
      updateViaCache: 'none',
    });
  });
  await expect
    .poll(() =>
      page.evaluate(
        async () =>
          (await navigator.serviceWorker.getRegistration('/e2e-update/'))?.waiting?.scriptURL,
      ),
    )
    .toContain('worker-v2.js');
  const waitingWorkerVersion = await page.evaluate(async () => {
    const waiting = (await navigator.serviceWorker.getRegistration('/e2e-update/'))?.waiting;
    if (!waiting) throw new Error('Fixture update worker is not waiting.');
    return new Promise<string>((resolve, reject) => {
      const channel = new MessageChannel();
      const timeout = setTimeout(
        () => reject(new Error('Waiting worker did not answer PING.')),
        2_000,
      );
      channel.port1.onmessage = (event) => {
        clearTimeout(timeout);
        resolve(String(event.data));
      };
      waiting.postMessage({ type: 'PING' }, [channel.port2]);
    });
  });
  expect(waitingWorkerVersion).toBe('v2');
  await expect(page.getByRole('button', { name: 'Restart to update' })).toBeVisible();
  const blockedClaim = await bridgeCall<{ kind: string }>(page, 'claimHead', 1_000);
  expect(blockedClaim.kind).toBe('claimed');
  await page.getByRole('button', { name: 'Restart to update' }).click();
  await expect(page.getByRole('status')).toContainText('Finish the active operation');
  expect(
    await page.evaluate(async () =>
      (await navigator.serviceWorker.getRegistration('/e2e-update/'))?.waiting?.scriptURL?.includes(
        'worker-v2.js',
      ),
    ),
  ).toBe(true);
  const synced = await bridgeCall<{ submitted: number }>(page, 'requestProductionSync', 1);
  expect(synced.submitted).toBe(0);
  // This fixture lease is released through the production lane on a one-second expiry.
  await page.waitForTimeout(1_100);
  const progressed = await bridgeCall<{ submitted: number }>(page, 'requestProductionSync', 1);
  expect(progressed.submitted).toBe(1);
  const previousUrl = page.url();
  await Promise.all([
    page.waitForNavigation({ waitUntil: 'load' }),
    page.getByRole('button', { name: 'Restart to update' }).click(),
  ]);
  await page.waitForFunction(() => Boolean((window as Window & { __avylE2E?: unknown }).__avylE2E));
  expect(page.url()).toBe(previousUrl);
  await page.waitForFunction(() => Boolean((window as Window & { __avylE2E?: unknown }).__avylE2E));
  await bridgeCall(page, 'ready');
  await expect
    .poll(() => page.evaluate(() => navigator.serviceWorker.controller?.scriptURL ?? ''))
    .toContain('worker-v2.js');
  const activeWorkerVersion = await page.evaluate(
    async () =>
      new Promise<string>((resolve, reject) => {
        const controller = navigator.serviceWorker.controller;
        if (!controller) return reject(new Error('No active service worker controller.'));
        const channel = new MessageChannel();
        const timeout = setTimeout(
          () => reject(new Error('Active worker did not answer PING.')),
          2_000,
        );
        channel.port1.onmessage = (event) => {
          clearTimeout(timeout);
          resolve(String(event.data));
        };
        controller.postMessage({ type: 'PING' }, [channel.port2]);
      }),
  );
  expect(activeWorkerVersion).toBe('v2');
  expect(await bridgeCall<Array<{ deliveryState: string }>>(page, 'readOutbox')).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ deliveryState: 'DELIVERED' }),
      expect.objectContaining({ deliveryState: 'QUEUED' }),
    ]),
  );
});

test('blocked production update stays local, then a safe update blocks the other tab and preserves outbox', async ({
  page,
  context,
}) => {
  const second = await context.newPage();
  await addWaitingUpdate(page, second);
  await Promise.all([bridgeCall(page, 'ready'), bridgeCall(second, 'ready')]);
  const authority = await bridgeCall<Record<string, unknown>>(page, 'seedWorkerAuthority');
  await bridgeCall(second, 'adoptWorkerAuthority', authority);
  await second.evaluate(() => {
    const observed = window as Window & {
      __avylUpdateRequiredCount?: number;
      __avylUpdateRuntimeId?: string;
    };
    observed.__avylUpdateRequiredCount = 0;
    const channel = new BroadcastChannel('avyl:browser-coordination:v1');
    channel.addEventListener('message', (event) => {
      if ((event.data as { event?: unknown })?.event === 'APP_UPDATE_REQUIRED') {
        observed.__avylUpdateRequiredCount = (observed.__avylUpdateRequiredCount ?? 0) + 1;
        observed.__avylUpdateRuntimeId = (event.data as { runtimeId: string }).runtimeId;
      }
    });
  });

  await bridgeCall(page, 'enqueueSale');
  expect((await bridgeCall<{ kind: string }>(page, 'claimHead', 1_000)).kind).toBe('claimed');
  await page.getByRole('button', { name: 'Restart to update' }).click();
  await expect(page.getByRole('status')).toContainText('Finish the active operation');
  await expect
    .poll(() =>
      second.evaluate(
        () => (window as Window & { __avylUpdateRequiredCount?: number }).__avylUpdateRequiredCount,
      ),
    )
    .toBe(0);
  await expect
    .poll(() =>
      bridgeCall<{ state: string; capabilities: { canCreateOfflineOperation: boolean } }>(
        second,
        'readStartupState',
      ),
    )
    .toMatchObject({ state: 'ONLINE_READY', capabilities: { canCreateOfflineOperation: true } });
  await bridgeCall(second, 'readProjection');
  const refreshesBefore = await bridgeCall<number>(second, 'readRuntimeRefreshCount');
  await bridgeCall(second, 'requestRuntimeRefresh');
  expect(await bridgeCall<number>(second, 'readRuntimeRefreshCount')).toBe(refreshesBefore + 1);
  await expect(page.getByRole('button', { name: 'Restart to update' })).toBeEnabled();
  expect(
    await page.evaluate(async () =>
      (await navigator.serviceWorker.getRegistration('/e2e-update/'))?.waiting?.scriptURL?.includes(
        'worker-v2.js',
      ),
    ),
  ).toBe(true);

  // The other tab remains a functioning production repository/sync caller
  // while the blocked update is still only a local preflight.
  await bridgeCall(second, 'enqueueSale');
  await page.waitForTimeout(1_100);
  await bridgeCall(second, 'requestProductionSync');
  await bridgeCall(second, 'enqueueSale');
  expect((await bridgeCall<{ kind: string }>(second, 'claimHead', 1_000)).kind).toBe('claimed');
  await page.waitForTimeout(1_100);
  await bridgeCall(second, 'requestProductionSync');
  await bridgeCall(page, 'enqueueSale');

  const previousUrl = page.url();
  await Promise.all([
    page.waitForNavigation({ waitUntil: 'load' }),
    page.getByRole('button', { name: 'Restart to update' }).click(),
  ]);
  expect(page.url()).toBe(previousUrl);
  await page.waitForFunction(() => Boolean((window as Window & { __avylE2E?: unknown }).__avylE2E));
  await expect
    .poll(() =>
      second.evaluate(
        () => (window as Window & { __avylUpdateRequiredCount?: number }).__avylUpdateRequiredCount,
      ),
    )
    .toBe(1);
  expect(
    await second.evaluate(
      () => (window as Window & { __avylUpdateRuntimeId?: string }).__avylUpdateRuntimeId,
    ),
  ).not.toBe(await bridgeCall(page, 'readRuntimeId'));
  expect(await bridgeCall<boolean>(second, 'readAppUpdateRequiredObserved')).toBe(true);
  await expect
    .poll(() => bridgeCall<{ state: string; diagnostic?: string }>(second, 'readStartupState'))
    .toMatchObject({ state: 'FATAL_STARTUP_ERROR', diagnostic: 'app_update_required' });
  await expect
    .poll(() => page.evaluate(() => navigator.serviceWorker.controller?.scriptURL ?? ''))
    .toContain('worker-v2.js');
  expect(await bridgeCall<Array<{ deliveryState: string }>>(page, 'readOutbox')).toEqual(
    expect.arrayContaining([expect.objectContaining({ deliveryState: 'QUEUED' })]),
  );
});

test('production database versionchange marks the old tab outdated and preserves its rows', async ({
  page,
  context,
}) => {
  const second = await openPair(page, context);
  const authority = await seedPair(page, second);
  await bridgeCall(page, 'enqueueSale');
  await bridgeCall(second, 'bumpDatabaseVersionForTest');
  await expect.poll(() => bridgeCall<boolean>(page, 'readDatabaseOutdated')).toBe(true);
  await expect(
    page.getByText('AVYL was updated. Refresh this tab before continuing.').first(),
  ).toBeVisible();
  expect(await bridgeCall<number>(second, 'readOutboxCountAfterVersionChange')).toBe(1);
  expect(await bridgeCall<Record<string, unknown>>(second, 'currentAuthority')).toMatchObject({
    shopId: authority.shopId,
  });
});
