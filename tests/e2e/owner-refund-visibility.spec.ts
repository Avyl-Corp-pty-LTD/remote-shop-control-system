import { expect, test } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { bootSignedIn, navigateInApp } from './support/inventory-browser';
import {
  asOf,
  attentionPage,
  baseOwnerReads,
  expectNoHorizontalScroll,
  RESPONSIVE_WIDTHS,
  routeRpc,
  type RoutedCall,
} from './support/owner-resolution-browser';

// E2E-T3 (design §12.1): live 13.2B refund records are visible to the Owner read-only, with the
// approval-is-not-proof wording, on Attention, Home and Activity. No refund action exists.

const authorizationId = '2f000000-0000-4000-8000-000000000001';
const saleId = '2f000000-0000-4000-8000-000000000002';
const attemptId = '2f000000-0000-4000-8000-000000000003';
const sessionId = '2f000000-0000-4000-8000-000000000004';

const refundItem = {
  attentionId: `refund:${authorizationId}`,
  type: 'A1',
  severity: 'ACTION_REQUIRED',
  effectRisk: 'POSSIBLE_CASH_CUSTODY',
  status: 'OPEN',
  openedAt: '2026-10-22T08:00:00.123456+02:00',
  canonicalRef: { kind: 'refund_authorization', id: authorizationId, saleId },
  titleCode: 'A1',
  params: { amountCents: '4500', reasonCode: 'refund_attempt_unresolved' },
  // Live 13.2B shape: an unresolved parent always carries its unresolved attempt child.
  childReasons: [
    {
      reasonCode: 'refund_attempt_unresolved',
      canonicalRef: { kind: 'refund_attempt', id: attemptId, sessionId },
      severity: 'ACTION_REQUIRED',
    },
  ],
  actionRoute: 'refund',
  quality: 'NEEDS_ATTENTION',
  sourceLatestAt: '2026-10-22T08:05:00.000000+02:00',
};

test('E2E-T3 Owner sees refund status read-only on Attention, Home and Activity', async ({
  page,
}) => {
  const calls: RoutedCall[] = [];
  const handlers = baseOwnerReads(false);
  const home = handlers.owner_home_summary!;
  handlers.owner_home_summary = async (body) => ({
    ...((await home(body)) as Record<string, unknown>),
    attention: { status: 'AVAILABLE', actionableCount: 1, hasMore: false },
    refundLifecycle: {
      unresolvedAttempts: 1,
      executedNotCompleted: 0,
      revokedAuthorizerUntouched: 0,
      nearExpiry: 0,
    },
  });
  handlers.owner_attention_page = () => attentionPage([refundItem]);
  handlers.refund_execution_tasks = () => ({
    status: 'AVAILABLE',
    asOf,
    tasks: [
      {
        authorizationId,
        saleId,
        state: 'executing',
        authorizedAt: '2026-10-22T07:00:00.000Z',
        expiresAt: '2026-10-23T07:00:00.000Z',
        authorizedBy: '2f000000-0000-4000-8000-00000000000a',
        authorizedRole: 'owner',
        amountCents: '4500',
        method: 'cash',
        amountToExecuteCents: '4500',
        action: 'report',
        attemptId,
        attemptOutcome: 'unresolved',
        executionSessionId: sessionId,
        cardLegExecuted: false,
      },
    ],
  });
  handlers.owner_activity_feed_v2 = () => ({
    definitionVersion: 2,
    asOf,
    status: 'AVAILABLE',
    quality: 'COMPLETE',
    eventClassFilter: 'ALL',
    sessionFilter: null,
    from: null,
    toExclusive: null,
    items: [
      {
        definitionVersion: 2,
        shopId: '10000000-0000-4000-8000-000000000001',
        eventId: 'refund-event-1',
        eventClass: 'BUSINESS_EVENT',
        sourceClass: 'refund',
        eventType: 'sale.refund.authorized',
        summaryCode: 'refund_state_changed',
        serverTime: '2026-10-22T07:00:00.000Z',
        recordedAt: '2026-10-22T07:00:00.000Z',
        eventSessionId: sessionId,
        sessionId,
        operationId: null,
        clientCreatedAt: null,
        actorRole: 'owner',
        actorRef: null,
        effectStatus: 'COMMAND_ACCEPTED_EFFECT_NOT_IMPLIED',
        source: { table: 'refund_authorizations', id: authorizationId },
        sourceId: authorizationId,
        canonicalRef: { kind: 'refund_authorization', id: authorizationId },
        detailRoute: '/owner/attention',
      },
      {
        definitionVersion: 2,
        shopId: '10000000-0000-4000-8000-000000000001',
        eventId: 'refund-event-2',
        eventClass: 'BUSINESS_EVENT',
        sourceClass: 'refund',
        eventType: 'sale.refund.attempt_reported',
        summaryCode: 'refund_attempt_uncertain',
        serverTime: '2026-10-22T07:30:00.000Z',
        recordedAt: '2026-10-22T07:30:00.000Z',
        eventSessionId: sessionId,
        sessionId,
        operationId: null,
        clientCreatedAt: null,
        actorRole: 'worker',
        actorRef: null,
        effectStatus: 'COMMAND_ACCEPTED_EFFECT_NOT_IMPLIED',
        source: { table: 'refund_authorizations', id: authorizationId },
        sourceId: authorizationId,
        canonicalRef: { kind: 'refund_authorization', id: authorizationId },
        detailRoute: '/owner/attention',
      },
    ],
    count: 2,
    hasMore: false,
    nextCursor: null,
  });

  await bootSignedIn(page, 'owner');
  await routeRpc(page, handlers, calls);

  await navigateInApp(page, '/owner');
  await expect(page.getByText('Refunds needing action').first()).toBeVisible();
  const homeAxe = await new AxeBuilder({ page }).analyze();
  expect(homeAxe.violations, JSON.stringify(homeAxe.violations)).toEqual([]);

  await navigateInApp(page, `/owner/attention?item=refund:${authorizationId}`);
  const panel = page
    .locator('.owner-attention-desktop-host')
    .getByRole('region', { name: 'Refund status' });
  await expect(panel).toBeVisible();
  await expect(
    panel.getByText(
      'Approval is not proof that a refund happened. Only a reported and finalised refund changes cash, card or credit records.',
    ),
  ).toBeVisible();
  await expect(panel.getByRole('button')).toHaveCount(0);
  await expect(page.locator('a[href="/owner/refund"]')).toHaveCount(0);
  await expect(page.getByText(/\brefunded\b|paid out/iu)).toHaveCount(0);
  const attentionAxe = await new AxeBuilder({ page }).analyze();
  expect(attentionAxe.violations, JSON.stringify(attentionAxe.violations)).toEqual([]);
  for (const width of RESPONSIVE_WIDTHS) {
    await page.setViewportSize({ width, height: 900 });
    await expectNoHorizontalScroll(page);
  }

  await page.setViewportSize({ width: 1280, height: 900 });
  await navigateInApp(page, '/owner/activity');
  await expect(page.getByText('refund state changed').first()).toBeVisible();
  await expect(page.getByText('refund attempt uncertain').first()).toBeVisible();
  const activityAxe = await new AxeBuilder({ page }).analyze();
  expect(activityAxe.violations, JSON.stringify(activityAxe.violations)).toEqual([]);
  // Read-only: no refund mutation RPC was issued by any screen.
  expect(
    calls
      .map((call) => call.name)
      .filter((name) => /refund_(authorize|start|report|cancel|finali)/u.test(name)),
  ).toEqual([]);
});
