import { expect, test } from '@playwright/test';
import {
  bootSignedIn,
  CORS,
  navigateInApp,
  stubRpc,
  type RecordedCall,
} from './support/inventory-browser';

test('Worker counts cash blind, reviews the canonical result, and closes once', async ({
  page,
}) => {
  const authority = await bootSignedIn(page, 'worker');
  const calls: RecordedCall[] = [];
  let counted = false;
  let sessionState = 'closing';

  await page.route('**/rest/v1/shop_sessions*', (route) =>
    route.fulfill({
      status: 200,
      headers: CORS,
      contentType: 'application/json',
      body: JSON.stringify({
        id: authority.sessionId,
        shop_id: authority.shopId,
        state: sessionState,
        business_date: '2026-10-13',
        opened_at: '2026-10-13T08:00:00Z',
        closed_at: sessionState === 'closed' ? '2026-10-13T17:00:00Z' : null,
        opened_by: authority.userId,
        closed_by: sessionState === 'closed' ? authority.userId : null,
        created_at: '2026-10-13T08:00:00Z',
      }),
    }),
  );
  await page.route('**/rest/v1/shop_session_state_history*', (route) =>
    route.fulfill({ status: 200, headers: CORS, contentType: 'application/json', body: '[]' }),
  );
  await stubRpc(
    page,
    {
      get_cash_visibility_state: () => ({
        state: counted ? 'CASH_REVEALED_POST_COUNT' : 'CASH_BLIND_CLOSING_PRECOUNT',
        closingAttemptSeq: 2,
        visibilityGeneration: 3,
        contextId: '6a1f0000-0000-4000-8000-000000000099',
        countId: counted ? '6a1f0000-0000-4000-8000-000000000098' : null,
        leaseSeconds: 30,
      }),
      get_cash_count_context: () => ({
        sessionId: authority.sessionId,
        closingAttemptSeq: 2,
        visibilityGeneration: 3,
        contextId: '6a1f0000-0000-4000-8000-000000000099',
      }),
      get_cash_count_result: () =>
        counted
          ? {
              visibility: 'revealed_post_count',
              sessionId: authority.sessionId,
              closingAttemptSeq: 2,
              countId: '6a1f0000-0000-4000-8000-000000000098',
              expectedCents: '15000',
              countedCents: '12345',
              varianceCents: '-2655',
              retainedTargetCents: '10000',
              retainedCents: '10000',
              expectedDepositCents: '2345',
            }
          : { visibility: 'blind' },
      cash_count: (body) => {
        counted = true;
        const envelope = (body as { p_envelope: { payload: Record<string, unknown> } }).p_envelope;
        expect(envelope.payload.countedCents).toBe('12345');
        expect(envelope.payload).not.toHaveProperty('expectedCents');
        expect(envelope.payload.localPhysicalOperationAttestation).toMatchObject({ queued: 0 });
        return { state: 'accepted', code: 'cash_counted' };
      },
      close_shop_session_v2: () => {
        sessionState = 'closed';
        return { closed: true };
      },
      get_session_close_result: () => ({
        closeId: '6a1f0000-0000-4000-8000-000000000097',
      }),
    },
    calls,
  );

  await navigateInApp(page, '/worker/cash-count');
  await expect(page.getByRole('heading', { name: 'Count cash' })).toBeVisible();
  await expect(page.getByText('Expected cash')).toHaveCount(0);
  await page.getByLabel('Total cash counted (R)').fill('123.45');
  await page.getByRole('button', { name: 'Submit count' }).click();

  await expect(page.getByText('Expected cash')).toBeVisible();
  await expect(page.getByText('R150.00')).toBeVisible();
  await expect(page.getByText('R123.45')).toBeVisible();
  await expect(page.getByText('-R26.55')).toBeVisible();
  await expect(page.getByText('R100.00')).toBeVisible();
  await expect(page.getByText('R23.45')).toBeVisible();
  await page.getByRole('button', { name: 'Close shop' }).click();
  await expect.poll(() => calls.map((call) => call.name)).toContain('close_shop_session_v2');
  await expect(
    page.getByText('There is no active closing count. Return to the shop home.'),
  ).toBeVisible();
});
