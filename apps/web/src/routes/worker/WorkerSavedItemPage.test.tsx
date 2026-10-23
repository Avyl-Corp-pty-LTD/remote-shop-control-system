import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ResolutionCommandAttemptRecord } from '../../data/local/resolution-journal';
import { savedItemStatusForTest } from '../../test/support/saved-item-status';
import type { WorkerSavedItemStatus } from './saved-item-data';
import WorkerSavedItemPage, { NOT_ON_THIS_TABLET } from './WorkerSavedItemPage';
import {
  workerHeadlineCopy,
  type WorkerHeadlineKey,
} from '../../features/resolution/worker-presentation';

const mocks = vi.hoisted(() => ({
  item: null as WorkerSavedItemStatus | null,
  canSync: true,
  session: { id: '30000000-0000-4000-8000-000000000001', state: 'active' } as null | {
    id: string;
    state: string;
  },
  send: vi.fn(),
  reads: vi.fn(),
}));

vi.mock('../../auth/useAccess', () => ({
  useAccess: () => ({
    startupState: mocks.canSync ? 'ONLINE_READY' : 'OFFLINE_READY',
    capabilities: { canSync: mocks.canSync, canViewOperationalProjection: true },
    account: {
      userId: '20000000-0000-4000-8000-000000000001',
      shopId: '10000000-0000-4000-8000-000000000001',
      membershipId: '21000000-0000-4000-8000-000000000001',
      role: 'worker',
      deviceId: '22000000-0000-4000-8000-000000000001',
      shopName: 'Test Shop',
      verifiedAt: '2026-10-10T08:00:00.000Z',
      authGeneration: 4,
    },
    inspectSignOutWork: vi.fn(),
    signOut: vi.fn(),
    signOutError: null,
  }),
}));
vi.mock('../../features/sessions/useShopSession', () => ({
  useShopSession: () => ({ session: mocks.session, loading: false, stale: false }),
}));
vi.mock('../../data/local/database', () => ({ localDatabase: {} }));
vi.mock('./saved-item-data', () => ({
  readOwnWorkerSavedItemStatuses: (...args: unknown[]) => {
    mocks.reads(...args);
    return Promise.resolve(mocks.item ? [mocks.item] : []);
  },
}));
vi.mock('../../data/local/resolution-journal', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  reconcileUnrecordedSends: () => Promise.resolve(false),
}));
vi.mock('../../features/resolution/worker-claim', () => ({
  sendRecoveryClaim: (...args: unknown[]) => mocks.send(...args),
}));
vi.mock('../../data/remote/client', () => ({
  getSupabaseClient: () => ({ kind: 'ready', client: {} }),
}));
vi.mock('../../data/remote/resolution-transport', () => ({
  resolveResolutionAuthorization: () =>
    Promise.resolve({ actorId: '20000000-0000-4000-8000-000000000001', accessToken: 't' }),
  frozenResolutionTransport: () => () => ({ result: Promise.resolve({ kind: 'network_error' }) }),
}));

function renderDetail(operationId = mocks.item?.operationId ?? 'missing') {
  return render(
    <MemoryRouter initialEntries={[`/worker/saved/${operationId}`]}>
      <Routes>
        <Route path="/worker/saved/:operationId" element={<WorkerSavedItemPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

function submittedAttempt(
  overrides: Partial<ResolutionCommandAttemptRecord> = {},
): ResolutionCommandAttemptRecord {
  return {
    shopId: '10000000-0000-4000-8000-000000000001',
    actorId: '20000000-0000-4000-8000-000000000001',
    attemptId: '23000000-0000-4000-8000-000000000001',
    subjectKey: 'claim_source:40000000-0000-4000-8000-000000000001',
    intentDigest: 'a'.repeat(64),
    envelopeDigest: 'b'.repeat(64),
    operationId: '24000000-0000-4000-8000-000000000001',
    operationType: 'recovery.claim_submit',
    payloadVersion: 1,
    deviceId: '22000000-0000-4000-8000-000000000001',
    localSequence: 7,
    shopSessionId: '30000000-0000-4000-8000-000000000001',
    membershipId: '21000000-0000-4000-8000-000000000001',
    envelope: {},
    state: 'SUBMITTED',
    sendCount: 1,
    leaseOwnerToken: null,
    leaseStartedAt: null,
    inFlightUntil: null,
    sends: [
      {
        sendNo: 1,
        startedAt: '2026-10-22T08:00:00.000Z',
        envelopeDigest: 'b'.repeat(64),
        classifiedAt: '2026-10-22T08:00:01.000Z',
        evidence: 'E',
        possiblyCommitted: true,
        code: null,
        message: null,
        provenance: 'transport',
        httpStatus: null,
        outcomeState: null,
        payloadHash: null,
        metadataHash: null,
        replayed: null,
        canonicalFingerprint: null,
        evidenceFingerprint: 'c'.repeat(64),
      },
    ],
    possiblyCommittedSends: 1,
    rollbackCertainSends: 0,
    lastSignal: 'network_unknown',
    lastSignalToken: '23000000-0000-4000-8000-000000000001:1',
    terminalOutcome: null,
    terminalToken: null,
    terminalSendClass: null,
    resultCode: null,
    resultMessage: null,
    resultState: null,
    resultPayloadHash: null,
    resultMetadataHash: null,
    resultEntityId: null,
    resultReplayed: null,
    resultCanonicalFingerprint: null,
    resultProvenance: null,
    journalIntegrityFaults: [],
    journalIntegrityFaultOverflow: 0,
    createdAt: '2026-10-22T08:00:00.000Z',
    submittedAt: '2026-10-22T08:00:00.000Z',
    closedAt: null,
    ...overrides,
  } as ResolutionCommandAttemptRecord;
}

const local = (overrides: Partial<WorkerSavedItemStatus> = {}) =>
  savedItemStatusForTest({
    deliveryState: 'LOCAL_RECOVERY',
    headline: 'local_recovery',
    countedAsAttention: true,
    ...overrides,
  });

describe('Worker saved item detail (design §6.2, §8.3.3)', () => {
  beforeEach(() => {
    mocks.item = null;
    mocks.canSync = true;
    mocks.session = { id: '30000000-0000-4000-8000-000000000001', state: 'active' };
    mocks.send.mockReset().mockResolvedValue({ kind: 'registered' });
    mocks.reads.mockReset();
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
  });
  afterEach(cleanup);

  const states: [WorkerHeadlineKey, Partial<WorkerSavedItemStatus>, string][] = [
    ['pending_sync', {}, 'W-T1'],
    ['pending_check', { deliveryState: 'LEASED' }, 'W-T2'],
    ['awaiting_dependency', { deliveryState: 'AWAITING_DEPENDENCIES' }, 'W-T3'],
    ['accepted', { deliveryState: 'DELIVERED', businessOutcome: 'ACCEPTED' }, 'W-T4'],
    [
      'confirmed_by_shop_records',
      { deliveryState: 'DELIVERED', businessOutcome: 'ACCEPTED' },
      'W-T5',
    ],
    ['rejected', { deliveryState: 'DELIVERED', businessOutcome: 'REJECTED' }, 'W-T6'],
    ['needs_attention', { deliveryState: 'DELIVERED', businessOutcome: 'NEEDS_ATTENTION' }, 'W-T7'],
    ['local_recovery', { deliveryState: 'LOCAL_RECOVERY' }, 'W-T8'],
    ['claim_submitted', { deliveryState: 'LOCAL_RECOVERY', claimRegistered: true }, 'W-T10'],
    [
      'claim_envelope_unreadable',
      { deliveryState: 'LOCAL_RECOVERY', envelopeReadable: false },
      'W-T11',
    ],
  ];
  for (const [headline, overrides, id] of states)
    it(`${id} renders the ${headline} status card with its label and copy`, async () => {
      mocks.item = savedItemStatusForTest({ headline, ...overrides });
      renderDetail();
      const card = await screen.findByRole('status', { name: 'Status' });
      expect(within(card).getByText(workerHeadlineCopy[headline].label)).toBeInTheDocument();
      expect(within(card).getByText(workerHeadlineCopy[headline].copy)).toBeInTheDocument();
    });

  it('W-T8 offers "Send to Owner for review" with the tablet reference and recovery reason', async () => {
    mocks.item = local({ lastTransportMessageCode: 'local_sequence_conflict' });
    renderDetail();
    expect(await screen.findByRole('button', { name: 'Send to Owner for review' })).toBeEnabled();
    expect(
      screen.getByText("This tablet's numbering did not match the server."),
    ).toBeInTheDocument();
    expect(screen.getByLabelText(/7 F 3 A 9 1/u)).toHaveTextContent('7F3A91-000042');
    expect(
      screen.getByText(
        'Tell the Owner this reference if they ask. It only helps them find this report.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByText('On this tablet only — not a shop record')).toBeInTheDocument();
  });

  it('W-WF4/DUP-T1 sends once, only after the §6.3 confirmation, focusing the dialog heading', async () => {
    mocks.item = local();
    renderDetail();
    fireEvent.click(await screen.findByRole('button', { name: 'Send to Owner for review' }));
    const dialog = screen.getByRole('dialog', { name: 'Send this entry to the Owner?' });
    expect(
      within(dialog).getByRole('heading', { name: 'Send this entry to the Owner?' }),
    ).toHaveFocus();
    expect(
      within(dialog).getByText(
        "The Owner will see what this tablet saved. This does not record it and does not change cash or stock. Keep this tablet's saved items.",
      ),
    ).toBeInTheDocument();
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(mocks.send).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Send to Owner for review' }));
    const send = within(screen.getByRole('dialog')).getByRole('button', { name: 'Send' });
    fireEvent.click(send);
    fireEvent.click(send);
    await waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(1));
    expect(mocks.send.mock.calls[0]![1]).toMatchObject({
      shopSessionId: '30000000-0000-4000-8000-000000000001',
      membershipId: '21000000-0000-4000-8000-000000000001',
      authGeneration: 4,
    });
  });

  it('W-T9 an uncertain claim offers only "Send the same request again" with the resend dialog', async () => {
    mocks.item = local({ headline: 'claim_unconfirmed', openClaimAttempt: submittedAttempt() });
    renderDetail();
    expect(await screen.findByText('Not sure it was sent')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Send to Owner for review' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Send the same request again' }));
    const dialog = screen.getByRole('dialog', { name: 'Send the same request again?' });
    expect(
      within(dialog).getByText(
        'This sends exactly the same report. If it already arrived, nothing is sent twice.',
      ),
    ).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send again' }));
    await waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(1));
  });

  it('shows "Sending on another screen…" and disables resend while another tab holds the lease', async () => {
    const future = new Date(Date.now() + 10_000).toISOString();
    const attempt = submittedAttempt({
      sendCount: 2,
      leaseOwnerToken: '23000000-0000-4000-8000-000000000001:2',
      inFlightUntil: future,
      leaseStartedAt: new Date().toISOString(),
      lastSignal: null,
      lastSignalToken: null,
      sends: [
        ...submittedAttempt().sends,
        { ...submittedAttempt().sends[0]!, sendNo: 2, evidence: null, classifiedAt: null },
      ],
    });
    mocks.item = local({ headline: 'claim_unconfirmed', openClaimAttempt: attempt });
    renderDetail();
    expect(await screen.findByText('Sending on another screen…')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send the same request again' })).toBeDisabled();
  });

  it('W-T12 a persistent fault shows the amber integrity alert and no send control', async () => {
    mocks.item = local({
      headline: 'integrity_alarm',
      fault: {
        code: 'resolution_regression_observed',
        subjectKind: 'operation',
        storedRecordId: null,
        storedSeq: null,
        incomingRecordId: null,
        incomingSeq: null,
        firstObservedAt: null,
      },
    });
    renderDetail();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This tablet found shop records that do not agree. This item stays counted on this tablet. Do not change anything. Tell the Owner.',
    );
    expect(screen.queryByRole('button', { name: /send/i })).toBeNull();
  });

  it('W-T19 a journal integrity fault on the claim attempt shows the journal notice', async () => {
    mocks.item = local({ headline: 'integrity_alarm', journalFault: true });
    renderDetail();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This tablet received answers about sending this report that do not agree. The first answer is kept. Show this screen to the Owner. Do not enter it again.',
    );
    expect(screen.queryByRole('button', { name: /send/i })).toBeNull();
  });

  it('W-T18 an unreadable envelope shows no send control and never calls the adapter', async () => {
    mocks.item = local({ headline: 'claim_envelope_unreadable', envelopeReadable: false });
    renderDetail();
    expect(await screen.findByText("Can't send from this tablet")).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /send/i })).toBeNull();
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it('W-T13/OFF-T1 offline disables sending with the offline reason; nothing is prepared', async () => {
    mocks.canSync = false;
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
    mocks.item = local();
    renderDetail();
    expect(await screen.findByRole('button', { name: 'Send to Owner for review' })).toBeDisabled();
    expect(
      screen.getByText('Connect to the internet to send this to the Owner.'),
    ).toBeInTheDocument();
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it('OFF-T2 reconnecting enables sending without a reload', async () => {
    mocks.canSync = false;
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
    mocks.item = local();
    renderDetail();
    expect(await screen.findByRole('button', { name: 'Send to Owner for review' })).toBeDisabled();
    mocks.canSync = true;
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    window.dispatchEvent(new Event('online'));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Send to Owner for review' })).toBeEnabled(),
    );
    expect(screen.queryByText('Connect to the internet to send this to the Owner.')).toBeNull();
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it('W-T14 another actor or unknown id shows the neutral not-on-this-tablet message', async () => {
    mocks.item = null;
    renderDetail('40000000-0000-4000-8000-0000000000ff');
    expect(await screen.findByRole('heading', { name: NOT_ON_THIS_TABLET })).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: /Home/u }).length).toBeGreaterThan(0);
  });

  it('W-T15 offers no dismiss, hide or clear control in any state', async () => {
    for (const headline of Object.keys(workerHeadlineCopy) as WorkerHeadlineKey[]) {
      mocks.item = local({ headline });
      const view = renderDetail();
      await screen.findByText(workerHeadlineCopy[headline].label);
      expect(
        screen.queryByRole('button', { name: /dismiss|hide|clear|remove|delete|mark/i }),
      ).toBeNull();
      view.unmount();
    }
  });

  it('shows the per-domain totals lines from the stored settlement', async () => {
    mocks.item = savedItemStatusForTest({
      headline: 'needs_attention',
      deliveryState: 'DELIVERED',
      businessOutcome: 'NEEDS_ATTENTION',
      settlement: {
        operationId: '40000000-0000-4000-8000-000000000001',
        sessionId: '30000000-0000-4000-8000-000000000001',
        resolutionPolicy: 'unresolved_physical',
        deliveryLocalRecovery: false,
        cashUnresolvedPhysical: true,
        inventoryUnresolvedPhysical: true,
        cash: { effect: 'present', deltaCents: '1200', state: 'outstanding' },
        inventory: { effect: 'none' },
        referenceMissing: false,
        unverifiedProductIds: [],
        referencePendingIds: [],
        referenceCandidates: [],
        countedByDevice: true,
        anyClearedByResolution: false,
      },
    });
    renderDetail();
    expect(
      await screen.findByText(
        'Cash: this tablet still counts R12.00 in its till total, pending review.',
      ),
    ).toBeInTheDocument();
  });
});
