import { describe, expect, it } from 'vitest';
import { mayRenderWorkerExpected, workerStockVisibility } from './worker-stock-visibility';

const base = {
  online: true,
  canonicalReadSucceeded: true,
  sessionId: 's1',
  sessionState: 'active' as const,
  visibilityGeneration: 2,
};

describe('central Worker stock visibility authority', () => {
  it('requires a current ACTIVE grant bound to the current generation', () => {
    expect(
      workerStockVisibility({ ...base, activeGrant: { sessionId: 's1', visibilityGeneration: 2 } }),
    ).toBe('VISIBLE_CONFIRMED_ACTIVE');
    expect(
      workerStockVisibility({ ...base, activeGrant: { sessionId: 's1', visibilityGeneration: 1 } }),
    ).toBe('HIDDEN_UNCONFIRMED');
    expect(
      workerStockVisibility({
        ...base,
        activeGrant: { sessionId: 'old', visibilityGeneration: 2 },
      }),
    ).toBe('HIDDEN_UNCONFIRMED');
  });

  it('keeps a closing session blind and hides unknown or offline authority', () => {
    expect(
      workerStockVisibility({
        ...base,
        sessionState: 'closing',
        activeGrant: { sessionId: 's1', visibilityGeneration: 2 },
      }),
    ).toBe('BLIND_CLOSING');
    expect(
      workerStockVisibility({
        ...base,
        online: false,
        activeGrant: { sessionId: 's1', visibilityGeneration: 2 },
      }),
    ).toBe('HIDDEN_UNCONFIRMED');
    expect(
      workerStockVisibility({
        ...base,
        canonicalReadSucceeded: false,
        activeGrant: { sessionId: 's1', visibilityGeneration: 2 },
      }),
    ).toBe('HIDDEN_UNCONFIRMED');
  });

  it('uses separate post-count proof without requiring an ACTIVE grant', () => {
    const revealed = workerStockVisibility({
      ...base,
      sessionState: 'closing',
      latestClosingAttemptSeq: 4,
      postCountAuthorization: {
        sessionId: 's1',
        closingAttemptSeq: 4,
        visibilityGeneration: 2,
        countCommitted: true,
        revealReadSucceeded: true,
      },
    });
    expect(revealed).toBe('REVEALED_POST_WINDOW');
    expect(mayRenderWorkerExpected(revealed)).toBe(true);
    expect(
      workerStockVisibility({
        ...base,
        sessionState: 'closing',
        latestClosingAttemptSeq: 4,
        postCountAuthorization: {
          sessionId: 's1',
          closingAttemptSeq: 4,
          visibilityGeneration: 2,
          countCommitted: false,
          revealReadSucceeded: true,
        },
      }),
    ).toBe('BLIND_CLOSING');
    expect(
      workerStockVisibility({
        ...base,
        sessionState: 'closing',
        latestClosingAttemptSeq: 5,
        postCountAuthorization: {
          sessionId: 's1',
          closingAttemptSeq: 4,
          visibilityGeneration: 2,
          countCommitted: true,
          revealReadSucceeded: true,
        },
      }),
    ).toBe('BLIND_CLOSING');
  });

  it('allows a canonically confirmed CLOSED session without an ACTIVE grant or count', () => {
    const closed = workerStockVisibility({ ...base, sessionState: 'closed' });
    expect(closed).toBe('REVEALED_POST_WINDOW');
    expect(mayRenderWorkerExpected(closed)).toBe(true);
    expect(workerStockVisibility({ ...base, online: false, sessionState: 'closed' })).toBe(
      'HIDDEN_UNCONFIRMED',
    );
  });
});
