import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import {
  bootSignedIn,
  bridgeCall,
  navigateInApp,
  type SeededAuthority,
} from './support/inventory-browser';
import {
  attentionPage,
  baseOwnerReads,
  heldResponse,
  installTestSession,
  outcome,
  routeRpc,
  type Handler,
  type RoutedCall,
} from './support/owner-resolution-browser';

// E2E-T4 (design §16.4): one browser context, two pages sharing IndexedDB, with responses held,
// reordered and dropped. Reproduces J-T52 (overlapping identical sends after an early lease expiry,
// in both response orders) and J-T56 (D, then a crash during the next send) end to end. J-T44,
// J-T46 and J-T49 are covered by the journal unit suite; this file does not repeat them.

const operationId = '2d100000-0000-4000-8000-0000000000a1';
const LEASE_WAIT_MS = 16_000;
const operationItem = {
  attentionId: `operation:${operationId}`,
  type: 'C1',
  severity: 'CRITICAL',
  effectRisk: 'POSSIBLE_COMBINED',
  status: 'OPEN',
  openedAt: '2026-10-22T07:00:00.000Z',
  canonicalRef: { kind: 'operation', id: operationId },
  titleCode: 'C1',
  params: {},
  childReasons: [],
  actionRoute: 'attention',
  quality: 'NEEDS_ATTENTION',
  sourceLatestAt: null,
};
const subject = {
  subjectKind: 'operation',
  subjectId: operationId,
  resolutionSeq: 1,
  recordId: '2d100000-0000-4000-8000-0000000000b1',
  recordKind: 'verify',
  reasonCode: 'initial_review',
  note: null,
  closesSubject: false,
  ackActive: false,
  classifierVersion: 'rcss.resolution.exposure.v1',
  dispositions: [
    {
      lineNo: 1,
      domain: 'cash',
      productId: null,
      tier: 'unresolved',
      code: 'no_canonical_proof_available',
      classificationCode: 'no_canonical_proof_available',
      detail: null,
      proofCountId: null,
      proofDecisionLineId: null,
    },
  ],
  links: [],
};

async function joinSecondTab(context: BrowserContext, authority: SeededAuthority) {
  const page = await context.newPage();
  // Tab B gets a controllable clock so its view of the 15 s send lease can expire early while
  // tab A's request is still inside its 7 s client timeout ("forced early expiry", J-T52).
  await page.clock.install();
  await page.addInitScript(() => {
    (window as Window & { __avylE2E_MANUAL_STARTUP__?: boolean }).__avylE2E_MANUAL_STARTUP__ = true;
  });
  await page.route('**/auth/v1/**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        id: authority.userId,
        aud: 'authenticated',
        role: 'authenticated',
        email: 'owner@example.test',
        app_metadata: {},
        user_metadata: {},
        created_at: new Date().toISOString(),
      }),
    }),
  );
  await page.goto('/');
  await page.waitForFunction(() => Boolean((window as Window & { __avylE2E?: unknown }).__avylE2E));
  await bridgeCall(page, 'ready');
  await bridgeCall(page, 'adoptWorkerAuthority', authority);
  await installTestSession(page, authority.userId);
  return page;
}

const desktopPanel = (page: Page) =>
  page.locator('.owner-attention-desktop-host').getByRole('region', { name: 'Operation review' });

async function openItem(page: Page) {
  await page.setViewportSize({ width: 1280, height: 900 });
  await navigateInApp(page, `/owner/attention?item=operation:${operationId}`);
  await expect(desktopPanel(page).getByText('Checked — still open')).toBeVisible();
}

async function setup(context: BrowserContext, verify: Handler) {
  const calls: RoutedCall[] = [];
  const handlers: Record<string, Handler> = {
    ...baseOwnerReads(true),
    owner_attention_page: () => attentionPage([operationItem]),
    owner_resolution_subject: () => subject,
    resolution_verify: verify,
  };
  const pageA = await context.newPage();
  const authority = await bootSignedIn(pageA, 'owner');
  await installTestSession(pageA, authority.userId);
  const pageB = await joinSecondTab(context, authority);
  await routeRpc(context, handlers, calls);
  return { pageA, pageB, calls, authority };
}

type Attempt = {
  state: string;
  sendCount: number;
  terminalOutcome: string | null;
  lastSignal: string | null;
  lastSignalToken: string | null;
  leaseOwnerToken: string | null;
  terminalToken: string | null;
  sendEvidence: (string | null)[];
  possiblyCommittedSends: number;
  faultCount: number;
};
const attempts = (page: Page) => bridgeCall<Attempt[]>(page, 'readResolutionAttemptsForTest');

for (const order of ['newer first', 'older first'] as const)
  test(`E2E-T4/J-T52 overlapping identical sends from two tabs (${order}) give one result and no alarm`, async ({
    context,
  }) => {
    test.setTimeout(90_000);
    const first = heldResponse();
    const second = heldResponse();
    const envelopes: Record<string, unknown>[] = [];
    const { pageA, pageB, calls } = await setup(context, (body) => {
      envelopes.push(body.p_envelope as Record<string, unknown>);
      return { hold: envelopes.length === 1 ? first.hold : second.hold };
    });
    await openItem(pageA);
    await desktopPanel(pageA).getByRole('button', { name: 'Record canonical check' }).click();
    await expect.poll(() => envelopes.length).toBe(1);

    // t1's lease expires (for tab B) while its response is still held; B resends the frozen request.
    await pageB.clock.fastForward(LEASE_WAIT_MS);
    await openItem(pageB);
    await expect(
      desktopPanel(pageB).getByRole('heading', { name: 'Request not confirmed' }),
    ).toBeVisible();
    await desktopPanel(pageB).getByRole('button', { name: 'Send the same request again' }).click();
    await pageB.getByRole('dialog').getByRole('button', { name: 'Send again' }).click();
    await expect.poll(() => envelopes.length).toBe(2);
    expect(envelopes[1]).toEqual(envelopes[0]);

    const fresh = {
      status: 200,
      body: outcome(envelopes[0]!, 'accepted', 'resolution_recorded', false),
    };
    const replay = {
      status: 200,
      body: outcome(envelopes[0]!, 'accepted', 'resolution_recorded', true),
    };
    if (order === 'newer first') {
      second.release(fresh);
      await expect(
        desktopPanel(pageB).getByText('Review recorded. This item is still open.'),
      ).toBeVisible();
      first.release(replay);
    } else {
      first.release(fresh);
      await expect(
        desktopPanel(pageA).getByText('Review recorded. This item is still open.'),
      ).toBeVisible();
      second.release(replay);
    }
    await expect
      .poll(async () => (await attempts(pageA))[0])
      .toEqual(
        expect.objectContaining({
          state: 'TERMINAL',
          terminalOutcome: 'ACCEPTED',
          sendCount: 2,
          faultCount: 0,
        }),
      );
    for (const page of [pageA, pageB]) {
      await page.reload();
      await page.waitForFunction(() =>
        Boolean((window as Window & { __avylE2E?: unknown }).__avylE2E),
      );
      await bridgeCall(page, 'ready');
      const authority = await bridgeCall<SeededAuthority>(
        pageA === page ? pageB : pageA,
        'currentAuthority',
      );
      await bridgeCall(page, 'adoptWorkerAuthority', authority);
      await openItem(page);
      await expect(page.getByText('Answers for this request disagree')).toHaveCount(0);
      await expect(page.getByRole('heading', { name: 'Request not confirmed' })).toHaveCount(0);
    }
    expect(calls.filter((call) => call.name === 'resolution_verify')).toHaveLength(2);
  });

test('E2E-T4/J-T56 after "not saved", a crash during the next send never shows "not saved" again', async ({
  context,
}) => {
  test.setTimeout(60_000);
  const third = heldResponse();
  let sends = 0;
  const { pageA, authority } = await setup(context, () => {
    sends += 1;
    if (sends === 1)
      return {
        reply: {
          status: 409,
          body: {
            code: '40001',
            message: 'resolution_concurrent_canonical_state_changed',
            details: null,
            hint: null,
          },
        },
      };
    return { hold: third.hold };
  });
  await openItem(pageA);
  await desktopPanel(pageA).getByRole('button', { name: 'Record canonical check' }).click();
  await expect(
    desktopPanel(pageA).getByText(
      'Shop records changed while saving. This send was not saved. Send the same request again to apply it to the latest records.',
    ),
  ).toBeVisible();
  await desktopPanel(pageA).getByRole('button', { name: 'Send the same request again' }).click();
  await pageA.getByRole('dialog').getByRole('button', { name: 'Send again' }).click();
  await expect.poll(() => sends).toBe(2);
  await expect(desktopPanel(pageA).getByText('Sending…')).toBeVisible();
  await expect(desktopPanel(pageA).getByText(/not saved/u)).toHaveCount(0);

  // Kill the page before t3 resolves; the response is dropped.
  await pageA.reload();
  await pageA.waitForFunction(() =>
    Boolean((window as Window & { __avylE2E?: unknown }).__avylE2E),
  );
  await bridgeCall(pageA, 'ready');
  await bridgeCall(pageA, 'adoptWorkerAuthority', authority);
  await pageA.waitForTimeout(LEASE_WAIT_MS);
  await openItem(pageA);
  await expect(
    desktopPanel(pageA).getByRole('heading', { name: 'Request not confirmed' }),
  ).toBeVisible();
  await expect(desktopPanel(pageA).getByText(/could not confirm the result/u)).toBeVisible();
  await expect(pageA.getByText(/not saved|not changed|nothing was/iu)).toHaveCount(0);
  const [row] = await attempts(pageA);
  expect(row).toEqual(
    expect.objectContaining({
      state: 'SUBMITTED',
      sendCount: 2,
      lastSignal: 'result_not_recorded',
      possiblyCommittedSends: 1,
      faultCount: 0,
    }),
  );
  third.release({ status: 200, body: {} });
});

// J-T44 / J-T46 / J-T49: tab A sends t1 (held); tab B's clock passes A's 15 s lease, so B begins t2
// with the same frozen request; responses are then released or dropped in the stated order.
const RC4 = {
  status: 409,
  body: {
    code: '40001',
    message: 'resolution_concurrent_canonical_state_changed',
    details: null,
    hint: null,
  },
};
const GATEWAY = { status: 504, body: '<html>gateway timeout</html>' };

async function startOverlap(context: BrowserContext, second: () => Handler) {
  const first = heldResponse();
  const envelopes: Record<string, unknown>[] = [];
  const secondReply = second();
  const run = await setup(context, (body) => {
    envelopes.push(body.p_envelope as Record<string, unknown>);
    return envelopes.length === 1 ? { hold: first.hold } : secondReply(body);
  });
  await openItem(run.pageA);
  await desktopPanel(run.pageA).getByRole('button', { name: 'Record canonical check' }).click();
  await expect.poll(() => envelopes.length).toBe(1);
  await run.pageB.clock.fastForward(LEASE_WAIT_MS);
  await openItem(run.pageB);
  await desktopPanel(run.pageB)
    .getByRole('button', { name: 'Send the same request again' })
    .click();
  await run.pageB.getByRole('dialog').getByRole('button', { name: 'Send again' }).click();
  await expect.poll(() => envelopes.length).toBe(2);
  expect(envelopes[1]).toEqual(envelopes[0]);
  return { ...run, first, envelopes };
}

test('E2E-T4/J-T44 a stale E after a newer D changes only its own entry; the D signal stays', async ({
  context,
}) => {
  test.setTimeout(60_000);
  const { pageA, pageB, first } = await startOverlap(context, () => () => ({ reply: RC4 }));
  const conflict =
    'Shop records changed while saving. This send was not saved. Send the same request again to apply it to the latest records.';
  await expect(desktopPanel(pageB).getByText(conflict, { exact: false })).toBeVisible();
  first.release(GATEWAY);
  await expect
    .poll(async () => (await attempts(pageA))[0]?.sendEvidence)
    .toEqual(['UNRECORDED', 'D']);
  const [row] = await attempts(pageA);
  expect(row).toMatchObject({
    state: 'SUBMITTED',
    sendCount: 2,
    lastSignal: 'concurrent_state_changed',
    faultCount: 0,
  });
  expect(row!.lastSignalToken).toMatch(/:2$/u);
  for (const page of [pageA, pageB]) {
    await page.reload();
    await page.waitForFunction(() =>
      Boolean((window as Window & { __avylE2E?: unknown }).__avylE2E),
    );
    await bridgeCall(page, 'ready');
    await bridgeCall(
      page,
      'adoptWorkerAuthority',
      await bridgeCall(page === pageA ? pageB : pageA, 'currentAuthority'),
    );
    await openItem(page);
    await expect(desktopPanel(page).getByText(conflict, { exact: false })).toBeVisible();
    await expect(page.getByText('Answers for this request disagree')).toHaveCount(0);
  }
});

test('E2E-T4/J-T46 an older authoritative A after a newer E closes the attempt on t1', async ({
  context,
}) => {
  test.setTimeout(60_000);
  const { pageA, pageB, first, envelopes } = await startOverlap(context, () => () => ({
    reply: GATEWAY,
  }));
  await expect(
    desktopPanel(pageB).getByRole('heading', { name: 'Request not confirmed' }),
  ).toBeVisible();
  first.release({ status: 200, body: outcome(envelopes[0]!, 'accepted', 'resolution_recorded') });
  await expect
    .poll(async () => (await attempts(pageA))[0])
    .toEqual(
      expect.objectContaining({ state: 'TERMINAL', terminalOutcome: 'ACCEPTED', faultCount: 0 }),
    );
  const [row] = await attempts(pageA);
  expect(row!.terminalToken).toMatch(/:1$/u);
  expect(row!.sendEvidence).toEqual(['A', 'E']);
  for (const page of [pageA, pageB]) {
    await page.reload();
    await page.waitForFunction(() =>
      Boolean((window as Window & { __avylE2E?: unknown }).__avylE2E),
    );
    await bridgeCall(page, 'ready');
    await bridgeCall(
      page,
      'adoptWorkerAuthority',
      await bridgeCall(page === pageA ? pageB : pageA, 'currentAuthority'),
    );
    await openItem(page);
    await expect(
      desktopPanel(page).getByRole('heading', { name: 'Request not confirmed' }),
    ).toHaveCount(0);
    await expect(page.getByText('Answers for this request disagree')).toHaveCount(0);
  }
});

test('E2E-T4/J-T49 a resumed stale tab cannot clear the newer lease, set a signal or send', async ({
  context,
}) => {
  test.setTimeout(60_000);
  const second = heldResponse();
  const { pageA, first, envelopes } = await startOverlap(context, () => () => ({
    hold: second.hold,
  }));
  // t1 resumes late with an unknown result while t2 still holds its unexpired lease.
  first.release(GATEWAY);
  await expect
    .poll(async () => (await attempts(pageA))[0]?.sendEvidence)
    .toEqual(['UNRECORDED', null]);
  const [row] = await attempts(pageA);
  expect(row).toMatchObject({ state: 'SUBMITTED', sendCount: 2, lastSignal: null, faultCount: 0 });
  expect(row!.leaseOwnerToken).toMatch(/:2$/u);
  // Tab A cannot begin a send while t2's lease is unexpired.
  await expect(desktopPanel(pageA).getByText('Sending on another screen…')).toBeVisible();
  await expect(
    desktopPanel(pageA).getByRole('button', { name: 'Send the same request again' }),
  ).toBeDisabled();
  second.release({ status: 200, body: outcome(envelopes[0]!, 'accepted', 'resolution_recorded') });
  await expect
    .poll(async () => (await attempts(pageA))[0])
    .toEqual(
      expect.objectContaining({ state: 'TERMINAL', terminalOutcome: 'ACCEPTED', faultCount: 0 }),
    );
  expect((await attempts(pageA))[0]!.terminalToken).toMatch(/:2$/u);
});
