import 'fake-indexeddb/auto';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AttentionEnvelope } from '@avyl/sync-contracts';
import type {
  LocalRecoveryClaimsPage,
  OwnerResolutionSubject,
} from '../../data/remote/operation-resolution';
import type { RawTransportResult } from '../../features/resolution/outcome';
import { seedTestEnqueueAuthority } from '../../test/support/enqueue';
import { testOnlyWriteResolutionAttempt } from '../../test/support/resolution-journal-writer';
import { prepareOwnerDecision } from '../../features/resolution/owner-commands';
import { deriveTabletReference } from '../../features/resolution/tablet-reference';

const shop = '54000000-0000-4000-8000-0000000000a1';
const owner = '64000000-0000-4000-8000-0000000000a1';
const membership = '74000000-0000-4000-8000-0000000000a1';
const session = '84000000-0000-4000-8000-0000000000a1';
const operationId = '44000000-0000-4000-8000-0000000000a1';
const claimId = '94000000-0000-4000-8000-0000000000c1';
const claimDevice = '7f3a91c2-0000-4000-8000-0000000000d1';
const bread = '24000000-0000-4000-8000-00000000000a';
const milk = '24000000-0000-4000-8000-00000000000b';
const countId = '34000000-0000-4000-8000-0000000000c1';
const HASH = 'c'.repeat(64);

const mocks = vi.hoisted(() => ({
  deviceId: '',
  canSync: true,
  subject: null as unknown,
  subjectCalls: 0,
  claimPages: [] as unknown[],
  claimCalls: 0,
  sessionState: 'ACTIVE' as string,
  sent: [] as Record<string, unknown>[],
  respond: (() => ({ kind: 'network_error' })) as (
    envelope: Record<string, unknown>,
  ) => RawTransportResult | Promise<RawTransportResult>,
}));

vi.mock('../../data/local/database', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../data/local/database')>();
  return { ...actual, localDatabase: new actual.ShopLocalDatabase('resolution-panel-test') };
});
vi.mock('../../auth/useAccess', () => ({
  useAccess: () => ({
    account: {
      userId: '64000000-0000-4000-8000-0000000000a1',
      shopId: '54000000-0000-4000-8000-0000000000a1',
      membershipId: '74000000-0000-4000-8000-0000000000a1',
      role: 'owner',
      deviceId: mocks.deviceId,
      shopName: 'Shop',
      verifiedAt: '2026-10-22T08:00:00.000Z',
      authGeneration: 1,
    },
    capabilities: { canSync: mocks.canSync, canAccessOwnerOnlineRoutes: true },
  }),
}));
vi.mock('../../data/remote/client', () => ({
  getSupabaseClient: () => ({ kind: 'ready', client: {} }),
}));
vi.mock('../../data/remote/operation-resolution', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../data/remote/operation-resolution')>();
  return {
    ...actual,
    operationResolutionReads: {
      subject: () => {
        mocks.subjectCalls += 1;
        const value = mocks.subject;
        if (value instanceof Error) return Promise.reject(value);
        if (value === 'pending') return new Promise(() => undefined);
        return Promise.resolve(value);
      },
      claims: () => {
        const page = mocks.claimPages[mocks.claimCalls] ?? {
          claims: [],
          hasMore: false,
          nextCursor: null,
        };
        mocks.claimCalls += 1;
        return Promise.resolve(page);
      },
    },
  };
});
vi.mock('../../data/remote/owner-dashboard', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../data/remote/owner-dashboard')>();
  return {
    ...actual,
    ownerDashboardReads: {
      ...actual.ownerDashboardReads,
      session: () =>
        Promise.resolve({
          currentSession: {
            sessionId: '84000000-0000-4000-8000-0000000000a1',
            state: mocks.sessionState,
          },
        }),
    },
  };
});
vi.mock('../../features/inventory/inventory-client', () => ({
  loadStockProducts: () =>
    Promise.resolve([
      { productId: '24000000-0000-4000-8000-00000000000a', name: 'Bread loaf' },
      { productId: '24000000-0000-4000-8000-00000000000b', name: 'Milk 1 L' },
    ]),
}));
vi.mock('../../features/inventory/stock-reconciliation-client', () => ({
  loadStockReconciliation: () =>
    Promise.resolve([
      {
        countId: '34000000-0000-4000-8000-0000000000c1',
        countOrdinal: 14,
        recordedAt: '2026-10-21T10:00:00.000Z',
      },
    ]),
}));
vi.mock('../../data/remote/resolution-transport', () => ({
  resolveResolutionAuthorization: () =>
    Promise.resolve({ actorId: '64000000-0000-4000-8000-0000000000a1', accessToken: 't' }),
  frozenResolutionTransport: () => (envelope: Record<string, unknown>) => {
    mocks.sent.push(envelope);
    return { result: Promise.resolve(mocks.respond(envelope)) };
  },
}));

const { localDatabase } = await import('../../data/local/database');
const { ResolutionApiError } = await import('../../data/remote/operation-resolution');
const { ResolutionPanel } = await import('./ResolutionPanel');

function subject(overrides: Partial<OwnerResolutionSubject> = {}): OwnerResolutionSubject {
  return {
    subjectKind: 'operation',
    subjectId: operationId,
    resolutionSeq: 2,
    recordId: '45000000-0000-4000-8000-0000000000a2',
    recordKind: 'verify',
    reasonCode: 'recheck_other',
    note: null,
    closesSubject: false,
    ackActive: false,
    classifierVersion: 'rcss.resolution.exposure.v1',
    dispositions: [
      {
        lineNo: 1,
        domain: 'goods',
        productId: bread,
        tier: 'verified',
        code: 'represented_by_count_adjustment',
        classificationCode: 'represented_by_count_adjustment',
        detail: null,
        proofCountId: countId,
        proofDecisionLineId: null,
      },
      {
        lineNo: 2,
        domain: 'goods',
        productId: milk,
        tier: 'unresolved',
        code: 'count_decision_pending',
        classificationCode: 'count_decision_pending',
        detail: null,
        proofCountId: null,
        proofDecisionLineId: null,
      },
      {
        lineNo: 3,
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
} as unknown as AttentionEnvelope;
const claimItem = {
  ...operationItem,
  attentionId: `local_claim:${claimId}`,
  type: 'A1',
  canonicalRef: { kind: 'local_recovery_claim', id: claimId },
} as unknown as AttentionEnvelope;

function result(
  envelope: Record<string, unknown>,
  state: 'accepted' | 'rejected' | 'needs_attention',
  code: string,
): RawTransportResult {
  return {
    kind: 'response',
    httpStatus: 200,
    bodyText: JSON.stringify({
      kind: 'result',
      operationId: envelope.operationId,
      state,
      code,
      metadata: {},
      payloadHash: HASH,
      receivedAt: '2026-10-22T08:00:00.000Z',
      processedAt: '2026-10-22T08:00:01.000Z',
      replayed: false,
    }),
  };
}
const dbError = (code: string, message: string, httpStatus = 400): RawTransportResult => ({
  kind: 'response',
  httpStatus,
  bodyText: JSON.stringify({ code, message, details: null, hint: null }),
});

let settled: { closesSubject: boolean }[] = [];
function renderPanel(item: AttentionEnvelope = operationItem) {
  const client = new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <ResolutionPanel item={item} onCommandSettled={(value) => settled.push(value)} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
/** Decision buttons render disabled while the subject loads; wait until they are usable. */
async function enabledButton(name: string) {
  const button = await screen.findByRole('button', { name });
  await waitFor(() => expect(button).toBeEnabled());
  return button;
}
const checkButton = () => enabledButton('Record canonical check');

beforeEach(async () => {
  await localDatabase.open();
  await localDatabase.resolutionCommandAttempts.clear();
  const authority = await seedTestEnqueueAuthority(localDatabase, {
    shopId: shop,
    actorId: owner,
    membershipId: membership,
    shopSessionId: session,
    bindingRole: 'owner',
  });
  mocks.deviceId = authority.deviceId;
  mocks.canSync = true;
  mocks.subject = subject();
  mocks.subjectCalls = 0;
  mocks.claimPages = [];
  mocks.claimCalls = 0;
  mocks.sessionState = 'ACTIVE';
  mocks.sent = [];
  mocks.respond = () => ({ kind: 'network_error' });
  settled = [];
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
});
afterEach(cleanup);

describe('ResolutionPanel read states (design §8.2: O-T1…O-T11)', () => {
  it('O-T1 shows "Loading review…" while the subject read is pending', async () => {
    mocks.subject = 'pending';
    renderPanel();
    expect(await screen.findByText('Loading review…')).toBeInTheDocument();
  });

  it('O-T2 a failed read offers Refresh and disables decisions', async () => {
    mocks.subject = new Error('network');
    renderPanel();
    expect(await screen.findByText('Refresh to try again.')).toBeInTheDocument();
    expect(screen.getAllByText('Review details are unavailable.').length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: 'Refresh' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Record canonical check' })).toBeDisabled();
  });

  it('O-T3 a permission-denied read shows "Owner access is required." with no actions', async () => {
    mocks.subject = new ResolutionApiError('42501');
    renderPanel();
    expect(await screen.findByText('Owner access is required.')).toBeInTheDocument();
    expect(mocks.subjectCalls).toBe(1);
  });

  it('O-T4 a null subject is no longer eligible and hides decisions', async () => {
    mocks.subject = null;
    renderPanel();
    expect(await screen.findByText('No longer eligible for review')).toBeInTheDocument();
    expect(
      screen.getByText('This item has no reviewable record in this shop.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Record canonical check' })).toBeNull();
  });

  it('O-T5 an unchecked subject offers a first check and acknowledgement, no withdraw', async () => {
    mocks.subject = subject({
      resolutionSeq: 0,
      recordId: null,
      recordKind: null,
      reasonCode: null,
      dispositions: [],
      classifierVersion: null,
    });
    renderPanel();
    expect(await screen.findByText('Not yet checked')).toBeInTheDocument();
    expect(await checkButton()).toBeEnabled();
    expect(screen.getByRole('combobox', { name: 'Reason' })).toHaveValue('initial_review');
    expect(screen.getByRole('button', { name: 'Acknowledge without verifying…' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Withdraw acknowledgement…' })).toBeNull();
    expect(screen.queryByText(/Review #/u)).toBeNull();
  });

  it('O-T6/O-T10/O-T11 renders the checked state, effects, proof, summary and history', async () => {
    renderPanel();
    expect(await screen.findByText('Checked — still open')).toBeInTheDocument();
    expect(screen.getByText('2 effects have no proof in shop records.')).toBeInTheDocument();
    expect(screen.getByText('· Review #2', { exact: false })).toBeInTheDocument();
    const table = screen.getByRole('table', { name: 'Effects' });
    expect(
      await within(table).findByRole('rowheader', { name: 'Stock: Bread loaf' }),
    ).toBeInTheDocument();
    expect(within(table).getByText('Verified by shop records')).toBeInTheDocument();
    expect(
      await within(table).findByText('Stock count #14 · 21 Oct 2026 · approved adjustment'),
    ).toBeInTheDocument();
    expect(
      within(table).getByText('A later stock count is waiting for your decision.'),
    ).toBeInTheDocument();
    expect(
      within(table).getByText('Shop records cannot prove cash for a single entry. Stays open.'),
    ).toBeInTheDocument();
    expect(screen.getByText('1 of 3 effects verified. 2 still open.')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Review #2 is the latest. Earlier reviews: 1 (history view not yet available).',
      ),
    ).toBeInTheDocument();
    // A goods row with a count code preselects the count re-check reason (§7.4).
    expect(screen.getByRole('combobox', { name: 'Reason' })).toHaveValue(
      'recheck_after_count_decision',
    );
  });

  it('O-T7 an active acknowledgement offers Replace and Withdraw', async () => {
    mocks.subject = subject({
      recordKind: 'acknowledge',
      reasonCode: 'awaiting_external_information',
      ackActive: true,
      note: '<b>Supplier</b> to call back',
    });
    renderPanel();
    expect(await screen.findByText('Owner acknowledged — not verified')).toBeInTheDocument();
    expect(
      screen.getByText(
        'You recorded a statement. Effects stay open until shop records prove them.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Replace acknowledgement…' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Withdraw acknowledgement…' })).toBeEnabled();
    // SEC-T8: notes render as text.
    expect(screen.getByText('<b>Supplier</b> to call back')).toBeInTheDocument();
  });

  it('O-T8 a withdrawn acknowledgement reads "Acknowledgement withdrawn — still open"', async () => {
    mocks.subject = subject({ recordKind: 'withdraw', reasonCode: 'new_information' });
    renderPanel();
    expect(await screen.findByText('Acknowledgement withdrawn — still open')).toBeInTheDocument();
  });

  it('O-T9 a closed subject hides every decision', async () => {
    mocks.subject = subject({
      closesSubject: true,
      dispositions: [subject().dispositions[0]!],
    });
    renderPanel();
    expect(await screen.findByText('Closed — verified by shop records')).toBeInTheDocument();
    expect(screen.getByText('All effects verified. This item is closed.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Record canonical check' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Acknowledge/u })).toBeNull();
  });

  it('F-9 / OFF-T3 decisions are disabled outside trading and offline', async () => {
    mocks.sessionState = 'CLOSED';
    const view = renderPanel();
    expect(
      await screen.findByText('Reviews can be recorded only while the shop is trading.'),
    ).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Record canonical check' })).toBeDisabled();
    view.unmount();
    mocks.sessionState = 'ACTIVE';
    mocks.canSync = false;
    renderPanel();
    expect(await screen.findByText('Connect to make this change.')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Record canonical check' })).toBeDisabled();
  });
});

describe('ResolutionPanel claim subject (design §7.3)', () => {
  const claim = {
    claimId,
    deviceId: claimDevice,
    originalOperationId: operationId,
    originalLocalSequence: 42,
    operationType: 'sale.create',
    payloadVersion: 2,
    parseStatus: 'parsed',
    actorProvenanceStatus: 'enrollment_verified',
    submittedBy: owner,
    submittedRole: 'worker',
    recordedAt: '2026-10-22T08:00:00.000Z',
  } as const;

  it('shows device-reported claim facts with the derived tablet reference (REF-T2)', async () => {
    mocks.subject = subject({ subjectKind: 'local_claim', subjectId: claimId });
    mocks.claimPages = [
      {
        claims: [{ ...claim, claimId: '94000000-0000-4000-8000-0000000000c9' }],
        hasMore: true,
        nextCursor: { recordedAt: '2026-10-22T08:00:00.000Z', claimId },
      },
      { claims: [claim], hasMore: false, nextCursor: null },
    ] satisfies LocalRecoveryClaimsPage[];
    renderPanel(claimItem);
    expect(
      await screen.findByRole('heading', { name: 'Reported by a device — not a shop record' }),
    ).toBeInTheDocument();
    expect(screen.getByText('7F3A91-000042')).toBeInTheDocument();
    expect(deriveTabletReference(claimDevice, 42)).toBe('7F3A91-000042');
    expect(screen.getByText('Sale · version 2')).toBeInTheDocument();
    expect(screen.getByText('7f3a91c2')).toBeInTheDocument();
    expect(mocks.claimCalls).toBe(2);
  });

  it('stops after five pages and says "Claim details are unavailable."', async () => {
    mocks.subject = subject({ subjectKind: 'local_claim', subjectId: claimId });
    mocks.claimPages = Array.from({ length: 8 }, () => ({
      claims: [],
      hasMore: true,
      nextCursor: { recordedAt: '2026-10-22T08:00:00.000Z', claimId },
    }));
    renderPanel(claimItem);
    expect(await screen.findByText('Claim details are unavailable.')).toBeInTheDocument();
    expect(mocks.claimCalls).toBe(5);
  });
});

describe('ResolutionPanel commands (design §8.5.4, §11.3, §11.4: O-T12…O-T26)', () => {
  const outcomes: [string, (envelope: Record<string, unknown>) => RawTransportResult, string][] = [
    [
      'resolution_seq_stale',
      (e) => result(e, 'rejected', 'resolution_seq_stale'),
      'Someone else updated this item first. Your request was refused. Review the latest state before deciding again.',
    ],
    [
      'resolution_unchanged',
      (e) => result(e, 'rejected', 'resolution_unchanged'),
      'Nothing has changed since the last check.',
    ],
    [
      'resolution_closed',
      (e) => result(e, 'rejected', 'resolution_closed'),
      'This item is already closed by verified records.',
    ],
    [
      'resolution_session_stale',
      (e) => result(e, 'rejected', 'resolution_session_stale'),
      'Refused: reviews and reports can be sent only while the shop is trading.',
    ],
    [
      'resolution_subject_ineligible',
      (e) => result(e, 'rejected', 'resolution_subject_ineligible'),
      'This item is no longer eligible for review.',
    ],
    [
      'not_authorized (B1)',
      (e) => result(e, 'rejected', 'not_authorized'),
      'Owner access is required.',
    ],
    [
      'needs_attention',
      (e) => result(e, 'needs_attention', 'something_needs_attention'),
      'The request needs attention and was not recorded as a review.',
    ],
    [
      'B2 conflict',
      (e) => ({
        kind: 'response',
        httpStatus: 200,
        bodyText: JSON.stringify({
          kind: 'conflict',
          operationId: e.operationId,
          code: 'operation_id_conflict',
        }),
      }),
      'This request conflicts with an earlier one. Contact support.',
    ],
    [
      'DB_REJECTED 42501',
      () => dbError('42501', 'not_authorized', 403),
      'AVYL refused this request: access is required. It was not saved.',
    ],
  ];
  for (const [name, respond, copy] of outcomes)
    it(`shows the conclusive ${name} copy`, async () => {
      mocks.respond = respond;
      renderPanel();
      fireEvent.click(await checkButton());
      expect(await screen.findByText(copy)).toBeInTheDocument();
      expect(mocks.sent).toHaveLength(1);
    });

  it('ACCEPTED, still open: re-reads the subject and announces "Review recorded. This item is still open."', async () => {
    mocks.respond = (e) => {
      mocks.subject = subject({ resolutionSeq: 3 });
      return result(e, 'accepted', 'resolution_recorded');
    };
    renderPanel();
    fireEvent.click(await checkButton());
    expect(
      await screen.findByText('Review recorded. This item is still open.'),
    ).toBeInTheDocument();
    expect(screen.getByText('· Review #3', { exact: false })).toBeInTheDocument();
    expect(settled).toEqual([{ closesSubject: false }]);
    const payload = mocks.sent[0]!.payload as Record<string, unknown>;
    expect(payload).toEqual({
      subjectKind: 'operation',
      subjectId: operationId,
      expectedResolutionSeq: 2,
      reasonCode: 'recheck_after_count_decision',
    });
  });

  it('O-T29 ACCEPTED and closing reports closure only from the subject read', async () => {
    mocks.respond = (e) => {
      mocks.subject = subject({ resolutionSeq: 3, closesSubject: true });
      return result(e, 'accepted', 'resolution_recorded');
    };
    renderPanel();
    fireEvent.click(await checkButton());
    await waitFor(() => expect(settled).toEqual([{ closesSubject: true }]));
    expect(screen.queryByText('Review recorded. This item is still open.')).toBeNull();
  });

  it('retryable conflict (D) says this send was not saved and offers the same request again', async () => {
    mocks.respond = () => dbError('40001', 'resolution_concurrent_canonical_state_changed', 409);
    renderPanel();
    fireEvent.click(await checkButton());
    expect(
      await screen.findByText(
        'Shop records changed while saving. This send was not saved. Send the same request again to apply it to the latest records.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send the same request again' })).toBeEnabled();
  });

  it('O-T36 an uncertain send shows the frozen request; the resend sends it unchanged', async () => {
    renderPanel();
    fireEvent.click(await checkButton());
    expect(
      await screen.findByRole('heading', { name: 'Request not confirmed' }),
    ).toBeInTheDocument();
    const pending = screen.getByRole('region', { name: 'Pending request' });
    expect(pending).toHaveTextContent('was sent but AVYL could not confirm the result.');
    expect(within(pending).getByText('Record canonical check')).toBeInTheDocument();
    expect(within(pending).getByText('Re-check after a count decision')).toBeInTheDocument();
    // New decisions are hidden while the attempt is open.
    expect(screen.queryByRole('button', { name: 'Record canonical check' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Send the same request again' }));
    const dialog = screen.getByRole('dialog', { name: 'Send the same request again?' });
    expect(
      within(dialog).getByRole('heading', { name: 'Send the same request again?' }),
    ).toHaveFocus();
    expect(
      within(dialog).getByText(
        'This sends exactly the same request. If it was already saved, nothing is saved twice.',
      ),
    ).toBeInTheDocument();
    mocks.respond = (e) => result(e, 'accepted', 'resolution_recorded');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send again' }));
    await waitFor(() => expect(mocks.sent).toHaveLength(2));
    expect(mocks.sent[1]).toEqual(mocks.sent[0]);
    expect(
      await screen.findByText('Review recorded. This item is still open.'),
    ).toBeInTheDocument();
  });

  it('DUP-T3 a double click sends one request', async () => {
    let release: (value: RawTransportResult) => void = () => undefined;
    mocks.respond = () =>
      new Promise<RawTransportResult>((resolve) => {
        release = resolve;
      });
    renderPanel();
    const button = await checkButton();
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(mocks.sent).toHaveLength(1));
    release({ kind: 'network_error' });
    expect(
      await screen.findByRole('heading', { name: 'Request not confirmed' }),
    ).toBeInTheDocument();
    expect(mocks.sent).toHaveLength(1);
  });

  it('acknowledge dialog: required reason, disabled linking, note counter, frozen payload', async () => {
    mocks.respond = (e) => result(e, 'accepted', 'resolution_recorded');
    renderPanel();
    const trigger = await enabledButton('Acknowledge without verifying…');
    fireEvent.click(trigger);
    const dialog = screen.getByRole('dialog', { name: 'Acknowledge without verifying?' });
    expect(
      within(dialog).getByRole('heading', { name: 'Acknowledge without verifying?' }),
    ).toHaveFocus();
    expect(await within(dialog).findByText('Stock: Milk 1 L')).toBeInTheDocument();
    expect(within(dialog).getByText('Cash')).toBeInTheDocument();
    expect(
      within(dialog).getByRole('radio', { name: /Corrected by a separate entry/u }),
    ).toBeDisabled();
    const submit = within(dialog).getByRole('button', { name: 'Record acknowledgement' });
    expect(submit).toBeDisabled();
    fireEvent.click(within(dialog).getByRole('radio', { name: 'Waiting for outside information' }));
    fireEvent.change(within(dialog).getByRole('textbox', { name: /Note/u }), {
      target: { value: '  Supplier will call  ' },
    });
    expect(within(dialog).getByText('22/200')).toBeInTheDocument();
    fireEvent.click(submit);
    await waitFor(() => expect(mocks.sent).toHaveLength(1));
    expect(mocks.sent[0]!.operationType).toBe('resolution.acknowledge');
    expect(mocks.sent[0]!.payload).toEqual({
      subjectKind: 'operation',
      subjectId: operationId,
      expectedResolutionSeq: 2,
      reasonCode: 'awaiting_external_information',
      note: 'Supplier will call',
      linkedOperationIds: [],
    });
  });

  it('Escape closes a dialog and returns focus to its trigger', async () => {
    renderPanel();
    const trigger = await enabledButton('Acknowledge without verifying…');
    fireEvent.click(trigger);
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(trigger).toHaveFocus());
    expect(mocks.sent).toHaveLength(0);
  });

  it('a dialog re-reads the subject on open and disables submit when it changed (§11.4)', async () => {
    renderPanel();
    const trigger = await enabledButton('Acknowledge without verifying…');
    mocks.subject = subject({ resolutionSeq: 3 });
    fireEvent.click(trigger);
    const dialog = screen.getByRole('dialog');
    expect(
      await within(dialog).findByText('This item changed. Review it again.'),
    ).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('radio', { name: 'Other — reviewed' }));
    expect(within(dialog).getByRole('button', { name: 'Record acknowledgement' })).toBeDisabled();
  });

  it('withdraw dialog sends the withdraw payload with a null empty note', async () => {
    mocks.subject = subject({ recordKind: 'acknowledge', ackActive: true });
    mocks.respond = (e) => result(e, 'accepted', 'resolution_recorded');
    renderPanel();
    fireEvent.click(await enabledButton('Withdraw acknowledgement…'));
    const dialog = screen.getByRole('dialog', { name: 'Withdraw your acknowledgement?' });
    fireEvent.click(within(dialog).getByRole('radio', { name: 'Entered in error' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Withdraw acknowledgement' }));
    await waitFor(() => expect(mocks.sent).toHaveLength(1));
    expect(mocks.sent[0]!.payload).toEqual({
      subjectKind: 'operation',
      subjectId: operationId,
      expectedResolutionSeq: 2,
      reasonCode: 'acknowledgement_entered_in_error',
      note: null,
    });
  });

  it('a PREPARED attempt (never sent) offers Send and Discard — never sent', async () => {
    await prepareOwnerDecision(
      localDatabase,
      {
        shopId: shop,
        actorId: owner,
        deviceId: mocks.deviceId,
        membershipId: membership,
        shopSessionId: session,
      },
      { subjectKind: 'operation', subjectId: operationId },
      2,
      { kind: 'verify', reasonCode: 'recheck_other' },
    );
    renderPanel();
    expect(
      await screen.findByRole('heading', { name: 'Request not sent yet' }),
    ).toBeInTheDocument();
    expect(
      screen.getByText('A request was prepared on this device but never sent.'),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Discard — never sent' }));
    expect(await checkButton()).toBeEnabled();
    expect(mocks.sent).toHaveLength(0);
  });

  it('J-T17 an unconfirmed request is never sent automatically (30 min, focus, reconnect, remount)', async () => {
    const view = renderPanel();
    fireEvent.click(await checkButton());
    expect(
      await screen.findByRole('heading', { name: 'Request not confirmed' }),
    ).toBeInTheDocument();
    expect(mocks.sent).toHaveLength(1);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      vi.advanceTimersByTime(30 * 60_000);
      window.dispatchEvent(new Event('focus'));
      window.dispatchEvent(new Event('online'));
      document.dispatchEvent(new Event('visibilitychange'));
      view.unmount();
      renderPanel();
      expect(
        await screen.findByRole('heading', { name: 'Request not confirmed' }),
      ).toBeInTheDocument();
      vi.advanceTimersByTime(30 * 60_000);
    } finally {
      vi.useRealTimers();
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(mocks.sent).toHaveLength(1);
  });

  it('O-T37 a journal integrity fault shows the alarm with the first result and no clear control', async () => {
    renderPanel();
    fireEvent.click(await checkButton());
    await screen.findByRole('heading', { name: 'Request not confirmed' });
    const [attempt] = await localDatabase.resolutionCommandAttempts.toArray();
    await testOnlyWriteResolutionAttempt(localDatabase, {
      ...attempt!,
      journalIntegrityFaults: [
        {
          faultNo: 1,
          code: 'contradictory_canonical_result',
          sendToken: `${attempt!.attemptId}:1`,
          establishedToken: null,
          establishedFingerprint: null,
          incomingFingerprint: null,
          incoming: null,
          observedAt: '2026-10-22T08:00:02.000Z',
        },
      ],
    });
    cleanup();
    renderPanel();
    const alarm = await screen.findByRole('alert', { name: 'Answers for this request disagree' });
    expect(alarm).toHaveTextContent(
      'AVYL returned answers for this request that do not agree. The first answer is kept: We could not confirm whether this was saved. Contact support.',
    );
    expect(alarm).not.toHaveTextContent(/saves nothing twice|not saved/u);
    // The canonical regions render exactly as without the fault.
    expect(screen.getByText('Checked — still open')).toBeInTheDocument();
    expect(screen.getByText('1 of 3 effects verified. 2 still open.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send the same request again' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: /dismiss|clear|hide|remove/iu })).toBeNull();
  });
});
