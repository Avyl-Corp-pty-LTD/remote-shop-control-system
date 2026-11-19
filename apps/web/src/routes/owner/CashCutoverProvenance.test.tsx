import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  read: {} as { data?: unknown; isLoading?: boolean; isError?: boolean },
  load: vi.fn(),
}));
vi.mock('./use-owner-read', () => ({
  useOwnerRead: (module: string, _params: unknown, load: (shopId: string) => Promise<unknown>) => {
    void module;
    void load;
    return { ...mocks.read, refresh: vi.fn() };
  },
}));
vi.mock('../../data/remote/client', () => ({
  getSupabaseClient: () => ({ kind: 'ready', client: {} }),
}));
vi.mock('../../data/remote/owner-dashboard', () => ({
  ownerDashboardReads: { cashCutoverProvenanceV1: mocks.load },
}));

import { CashCutoverProvenance } from './CashCutoverProvenance';

const base = {
  contractVersion: 1,
  asOf: '2026-11-17T10:00:00+00:00',
  status: 'AVAILABLE',
};
const anchored = {
  ...base,
  anchored: true,
  evidenceClass: 'legacy_regime_1',
  anchorCountId: '11111111-1111-4111-8111-111111111111',
  anchorSessionId: '22222222-2222-4222-8222-222222222222',
  anchorBusinessDate: '2026-11-10',
  countedCents: '9500',
  selectedAt: '2026-11-17T09:00:00+00:00',
  supersededBySessionId: null,
  supersededBySessionBusinessDate: null,
};

beforeEach(() => {
  mocks.read = {};
});
afterEach(cleanup);

describe('CashCutoverProvenance', () => {
  it('renders nothing while loading, on failure, with no data or with no anchor', () => {
    for (const read of [
      { isLoading: true },
      { isError: true },
      {},
      { data: { ...base, anchored: false } },
    ]) {
      mocks.read = read;
      const { container } = render(<CashCutoverProvenance />);
      expect(container).toBeEmptyDOMElement();
      cleanup();
    }
  });

  it('prints the exact recorded amount and date, and says nothing was created or changed', () => {
    mocks.read = { data: anchored };
    render(<CashCutoverProvenance />);
    const note = screen.getByTestId('cash-cutover-provenance');
    expect(note).toHaveTextContent('Carried-forward cash basis');
    expect(note).toHaveTextContent('R95.00');
    expect(note).toHaveTextContent('before closing was activated');
    expect(note).toHaveTextContent(
      'did not add a count, an opening float or any cash movement, and the earlier records are unchanged',
    );
    expect(note).toHaveTextContent('Until the first blind count is closed');
  });

  it('says when blind counts have taken over, naming the session date from the reader', () => {
    mocks.read = {
      data: {
        ...anchored,
        supersededBySessionId: '33333333-3333-4333-8333-333333333333',
        supersededBySessionBusinessDate: '2026-11-17',
      },
    };
    render(<CashCutoverProvenance />);
    const note = screen.getByTestId('cash-cutover-provenance');
    expect(note).toHaveTextContent('has been your Workers’ blind counts');
    expect(note).not.toHaveTextContent('Until the first blind count is closed');
  });

  it('never invents a value: an unreadable amount is stated as such, not as zero', () => {
    mocks.read = { data: { ...anchored, countedCents: 'x' } };
    render(<CashCutoverProvenance />);
    expect(screen.getByTestId('cash-cutover-provenance')).toHaveTextContent(
      'an amount that could not be shown',
    );
  });
});
