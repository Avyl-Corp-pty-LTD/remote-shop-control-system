import { expect, test, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { bootSignedIn, bridgeCall, navigateInApp } from './support/inventory-browser';
import {
  attentionPage,
  baseOwnerReads,
  expectNoHorizontalScroll,
  installTestSession,
  outcome,
  RESPONSIVE_WIDTHS,
  routeRpc,
  type Handler,
  type RoutedCall,
} from './support/owner-resolution-browser';

// Sprint 13.4 Owner ResolutionPanel in a real browser: A11Y-T1 (axe across panel states, dialogs
// and the deep-link search status), A11Y-T2 (keyboard-only acknowledge and resend), RESP-T1.

const operationId = '2e000000-0000-4000-8000-0000000000a1';
const bread = '2e000000-0000-4000-8000-00000000000a';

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

function subject(overrides: Record<string, unknown> = {}) {
  return {
    subjectKind: 'operation',
    subjectId: operationId,
    resolutionSeq: 1,
    recordId: '2e000000-0000-4000-8000-0000000000b1',
    recordKind: 'verify',
    reasonCode: 'initial_review',
    note: null,
    closesSubject: false,
    ackActive: false,
    classifierVersion: 'rcss.resolution.exposure.v1',
    dispositions: [
      {
        lineNo: 1,
        domain: 'goods',
        productId: bread,
        tier: 'unresolved',
        code: 'no_later_count',
        classificationCode: 'no_later_count',
        detail: null,
        proofCountId: null,
        proofDecisionLineId: null,
      },
      {
        lineNo: 2,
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
    ...overrides,
  };
}

async function setup(page: Page, overrides: Record<string, Handler> = {}) {
  const calls: RoutedCall[] = [];
  const state = { subject: subject() };
  const handlers: Record<string, Handler> = {
    ...baseOwnerReads(true),
    owner_attention_page: () => attentionPage([operationItem]),
    owner_resolution_subject: () => state.subject,
    list_stock_products: () => [
      {
        productId: bread,
        name: 'Bread loaf',
        unitCode: 'each',
        unitMaxDecimals: 0,
        isActive: true,
        isSellable: true,
        isInitialized: true,
        expectedQuantityThousandths: '5000',
        lowStockThresholdThousandths: null,
        thresholdVersion: null,
        inTransitThousandths: '0',
        lastReceiptAt: null,
      },
    ],
    ...overrides,
  };
  const authority = await bootSignedIn(page, 'owner');
  await installTestSession(page, authority.userId);
  await routeRpc(page, handlers, calls);
  return { calls, state, handlers };
}

const panel = (page: Page) =>
  page.locator('.owner-attention-desktop-host').getByRole('region', { name: 'Operation review' });

async function axeClean(page: Page, label: string) {
  const result = await new AxeBuilder({ page }).analyze();
  expect(result.violations, `${label}: ${JSON.stringify(result.violations)}`).toEqual([]);
}

test.describe('Owner ResolutionPanel', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
  });

  test('A11Y-T1/A11Y-T2 keyboard-only acknowledgement with axe-clean states and dialog', async ({
    page,
  }) => {
    const { calls, state } = await setup(page, {
      resolution_acknowledge: (body) => {
        state.subject = subject({
          resolutionSeq: 2,
          recordKind: 'acknowledge',
          reasonCode: 'investigated_cause_unknown',
          note: 'Checked with supplier',
          ackActive: true,
        });
        return outcome(
          body.p_envelope as Record<string, unknown>,
          'accepted',
          'resolution_recorded',
        );
      },
    });
    await navigateInApp(page, `/owner/attention?item=operation:${operationId}`);
    await expect(panel(page).getByText('Checked — still open')).toBeVisible();
    await expect(panel(page).getByRole('rowheader', { name: 'Stock: Bread loaf' })).toBeVisible();
    await axeClean(page, 'checked state');

    const trigger = panel(page).getByRole('button', { name: 'Acknowledge without verifying…' });
    await expect(trigger).toBeEnabled();
    await trigger.focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Acknowledge without verifying?' });
    await expect(dialog).toBeVisible();
    await expect(
      dialog.getByRole('heading', { name: 'Acknowledge without verifying?' }),
    ).toBeFocused();
    await axeClean(page, 'acknowledge dialog');
    await page.keyboard.press('Tab');
    await expect(
      dialog.getByRole('radio', { name: 'I investigated; the cause is unknown' }),
    ).toBeFocused();
    await page.keyboard.press('Space');
    await page.keyboard.press('Tab');
    await expect(dialog.getByRole('textbox', { name: /Note/u })).toBeFocused();
    await page.keyboard.type('Checked with supplier');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await expect(dialog.getByRole('button', { name: 'Record acknowledgement' })).toBeFocused();
    await page.keyboard.press('Enter');

    await expect(panel(page).getByText('Owner acknowledged — not verified')).toBeVisible();
    await expect(panel(page).getByText('Review recorded. This item is still open.')).toBeVisible();
    const sent = calls.filter((call) => call.name === 'resolution_acknowledge');
    expect(sent).toHaveLength(1);
    expect((sent[0]!.body.p_envelope as { payload: unknown }).payload).toEqual({
      subjectKind: 'operation',
      subjectId: operationId,
      expectedResolutionSeq: 1,
      reasonCode: 'investigated_cause_unknown',
      note: 'Checked with supplier',
      linkedOperationIds: [],
    });
    await axeClean(page, 'acknowledged state');
  });

  test('A11Y-T2 keyboard-only resend of an unconfirmed request sends the frozen envelope', async ({
    page,
  }) => {
    let verifyCalls = 0;
    const { calls, state } = await setup(page, {
      resolution_verify: (body) => {
        verifyCalls += 1;
        if (verifyCalls === 1)
          return { reply: { status: 504, body: '<html>gateway timeout</html>' } };
        state.subject = subject({ resolutionSeq: 2, reasonCode: 'recheck_other' });
        return outcome(
          body.p_envelope as Record<string, unknown>,
          'accepted',
          'resolution_recorded',
        );
      },
    });
    await navigateInApp(page, `/owner/attention?item=operation:${operationId}`);
    const check = panel(page).getByRole('button', { name: 'Record canonical check' });
    await expect(check).toBeEnabled();
    await check.focus();
    await page.keyboard.press('Enter');
    await expect(panel(page).getByRole('heading', { name: 'Request not confirmed' })).toBeVisible();
    await expect(panel(page).getByText(/could not confirm the result/u)).toBeVisible();
    await expect(page.getByText(/not saved/u)).toHaveCount(0);
    await axeClean(page, 'pending request');

    const resend = panel(page).getByRole('button', { name: 'Send the same request again' });
    await resend.focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Send the same request again?' });
    await expect(
      dialog.getByRole('heading', { name: 'Send the same request again?' }),
    ).toBeFocused();
    await axeClean(page, 'resend dialog');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await expect(dialog.getByRole('button', { name: 'Send again' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(panel(page).getByText('Review recorded. This item is still open.')).toBeVisible();
    const sent = calls.filter((call) => call.name === 'resolution_verify');
    expect(sent).toHaveLength(2);
    expect(sent[1]!.body).toEqual(sent[0]!.body);
    expect(
      await bridgeCall<Array<{ state: string; sendCount: number; terminalOutcome: string | null }>>(
        page,
        'readResolutionAttemptsForTest',
      ),
    ).toEqual([
      expect.objectContaining({ state: 'TERMINAL', sendCount: 2, terminalOutcome: 'ACCEPTED' }),
    ]);
  });

  test('A11Y-T1/RESP-T1 deep-link search status and panel fit every width', async ({ page }) => {
    await setup(page);
    await navigateInApp(
      page,
      '/owner/attention?item=operation:2e000000-0000-4000-8000-0000000000ff',
    );
    await expect(page.getByText('Not found in the loaded items.')).toBeVisible();
    await expect(page.getByText(/closed/iu)).toHaveCount(0);
    await axeClean(page, 'search status');
    await navigateInApp(page, `/owner/attention?item=operation:${operationId}`);
    for (const width of RESPONSIVE_WIDTHS) {
      await page.setViewportSize({ width, height: 900 });
      await expect(
        page.getByText('Checked — still open').locator('visible=true').first(),
      ).toBeVisible();
      await expectNoHorizontalScroll(page);
    }
    await page.setViewportSize({ width: 360, height: 800 });
    await axeClean(page, 'phone panel');
  });
});
