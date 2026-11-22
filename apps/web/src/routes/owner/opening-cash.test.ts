import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CASH_ALREADY_STARTED_MESSAGE,
  OPENING_CASH_UNCONFIRMED,
  cashAlreadyStarted,
  openingCashAttemptId,
  openingCashView,
  parseOpeningCash,
  recordOpeningCash,
} from './opening-cash';

describe('parseOpeningCash', () => {
  it.each([
    ['0', '0', 'R0.00'],
    ['0.00', '0', 'R0.00'],
    ['0.0', '0', 'R0.00'],
    ['R0', '0', 'R0.00'],
    ['500', '50000', 'R500.00'],
    ['500.00', '50000', 'R500.00'],
    ['1500.5', '150050', 'R1500.50'],
    ['R 20.05', '2005', 'R20.05'],
    ['  250  ', '25000', 'R250.00'],
  ])('accepts %s as %s cents', (text, cents, display) => {
    expect(parseOpeningCash(text)).toEqual({ ok: true, cents, display });
  });

  it('accepts an empty till: zero is a legitimate opening amount', () => {
    const parsed = parseOpeningCash('0.00');
    expect(parsed.ok).toBe(true);
  });

  it.each([
    '',
    '   ',
    'abc',
    '-5',
    '-0',
    '12.345',
    '1,000',
    '.5',
    '5.',
    '1e3',
    '0x10',
    '007',
    'R',
    '12 34',
  ])('rejects %j with an explanation and no amount', (text) => {
    const parsed = parseOpeningCash(text);
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.message.length).toBeGreaterThan(10);
  });

  it('asks for 0.00 when nothing is entered, so an empty till is never an accident', () => {
    const parsed = parseOpeningCash('');
    expect(parsed.ok === false && parsed.message).toMatch(/0\.00 if the till is empty/u);
  });

  it('rejects an amount beyond the shared rand limit instead of sending it', () => {
    const parsed = parseOpeningCash('9'.repeat(30));
    expect(parsed.ok).toBe(false);
  });
});

describe('openingCashView', () => {
  const OPEN = { kind: 'state', state: 'OPEN', sessionId: 's' } as const;
  const loaded = (recorded: boolean) => ({ kind: 'loaded', recorded }) as const;

  it('offers the form only when the shop has no opening cash and the session is OPEN or absent', () => {
    expect(openingCashView({ readiness: loaded(false), session: OPEN })).toEqual({
      kind: 'ready',
      needsSession: false,
    });
    expect(openingCashView({ readiness: loaded(false), session: { kind: 'none' } })).toEqual({
      kind: 'ready',
      needsSession: true,
    });
  });

  it('never offers it once opening cash exists, whatever the session is', () => {
    for (const session of [
      OPEN,
      { kind: 'none' },
      { kind: 'state', state: 'ACTIVE', sessionId: 's' },
    ] as const) {
      expect(openingCashView({ readiness: loaded(true), session })).toEqual({ kind: 'recorded' });
    }
  });

  it.each(['ACTIVE', 'CLOSING', 'CLOSED'] as const)(
    'does not offer it in a %s session',
    (state) => {
      const view = openingCashView({
        readiness: loaded(false),
        session: { kind: 'state', state, sessionId: 's' },
      });
      expect(view.kind).toBe('not_allowed');
    },
  );

  it('says trading has started for ACTIVE and closing for CLOSING', () => {
    const active = openingCashView({
      readiness: loaded(false),
      session: { kind: 'state', state: 'ACTIVE', sessionId: 's' },
    });
    expect(active.kind === 'not_allowed' && active.message).toMatch(/Trading has started/u);
    const closing = openingCashView({
      readiness: loaded(false),
      session: { kind: 'state', state: 'CLOSING', sessionId: 's' },
    });
    expect(closing.kind === 'not_allowed' && closing.message).toMatch(/closing/u);
  });

  it('never guesses while either read is loading or has failed', () => {
    expect(openingCashView({ readiness: { kind: 'loading' }, session: OPEN }).kind).toBe(
      'checking',
    );
    expect(openingCashView({ readiness: { kind: 'failed' }, session: OPEN }).kind).toBe(
      'unavailable',
    );
    expect(openingCashView({ readiness: loaded(false), session: { kind: 'loading' } }).kind).toBe(
      'checking',
    );
    expect(openingCashView({ readiness: loaded(false), session: { kind: 'failed' } }).kind).toBe(
      'unavailable',
    );
  });
});

describe('openingCashAttemptId', () => {
  afterEach(() => localStorage.clear());

  it('is stable for the same shop, session and amount, so a retry replays the same request', () => {
    const first = openingCashAttemptId('shop', 'session', '50000');
    expect(openingCashAttemptId('shop', 'session', '50000')).toBe(first);
  });

  it('differs for a different amount or session', () => {
    const base = openingCashAttemptId('shop', 'session', '50000');
    expect(openingCashAttemptId('shop', 'session', '0')).not.toBe(base);
    expect(openingCashAttemptId('shop', 'other', '50000')).not.toBe(base);
  });
});

describe('recordOpeningCash', () => {
  afterEach(() => localStorage.clear());
  const input = { shopId: 'shop', sessionId: 'session', cents: '0' };
  const clientReturning = (result: unknown) => ({
    rpc: vi.fn(async (...args: [string, unknown]) => (args.length >= 0 ? result : undefined)),
  });

  it('sends exactly the writer arguments, including zero cents', async () => {
    const client = clientReturning({ data: { id: 'x' }, error: null });
    const outcome = await recordOpeningCash(client as never, input);
    expect(outcome).toEqual({ kind: 'recorded' });
    expect(client.rpc).toHaveBeenCalledWith('record_opening_cash_float', {
      p_shop_id: 'shop',
      p_float_id: expect.stringMatching(/^[0-9a-f-]{36}$/u),
      p_shop_session_id: 'session',
      p_amount_cents: '0',
    });
  });

  it('replays the same request id when the same attempt is repeated', async () => {
    const client = clientReturning({ data: {}, error: null });
    await recordOpeningCash(client as never, input);
    await recordOpeningCash(client as never, input);
    const ids = client.rpc.mock.calls.map((call) => (call[1] as { p_float_id: string }).p_float_id);
    expect(ids[0]).toBe(ids[1]);
  });

  it.each([
    ['opening_float_already_initialized', 'already_set', /cannot be changed/u],
    ['cash_control_already_initialized', 'cash_already_started', /Cash has already been recorded/u],
    ['session_not_current', 'not_open_session', /only be set while the shop is open for setup/u],
    ['not_authorized', 'not_authorised', /Only the shop Owner/u],
    ['amount_out_of_range', 'invalid_amount', /not accepted/u],
  ])('explains the server refusal %s', async (code, reason, message) => {
    const outcome = await recordOpeningCash(
      clientReturning({ data: null, error: { message: code, code: 'P0001' } }) as never,
      input,
    );
    expect(outcome).toMatchObject({ kind: 'refused', reason });
    expect(outcome.kind === 'refused' && outcome.message).toMatch(message);
  });

  it('treats a permission error code as not authorised', async () => {
    const outcome = await recordOpeningCash(
      clientReturning({
        data: null,
        error: { message: 'permission denied', code: '42501' },
      }) as never,
      input,
    );
    expect(outcome).toMatchObject({ kind: 'refused', reason: 'not_authorised' });
  });

  it('reports an unclear result as unconfirmed, never as recorded or refused', async () => {
    const failing = { rpc: vi.fn(async () => Promise.reject(new TypeError('Failed to fetch'))) };
    expect(await recordOpeningCash(failing as never, input)).toEqual({
      kind: 'unconfirmed',
      message: OPENING_CASH_UNCONFIRMED,
    });
    const odd = clientReturning({ data: null, error: { message: 'boom', code: '57014' } });
    expect((await recordOpeningCash(odd as never, input)).kind).toBe('unconfirmed');
  });
});

describe('replay id survives a reload or another tab', () => {
  afterEach(() => localStorage.clear());

  it('is kept in localStorage, so a retry from another tab replays the same record', () => {
    const first = openingCashAttemptId('shop', 'session', '50000');
    expect(localStorage.getItem('luna-opening-float:shop:session:50000')).toBe(first);
    // A "second tab" has no sessionStorage of its own but shares localStorage.
    sessionStorage.clear();
    expect(openingCashAttemptId('shop', 'session', '50000')).toBe(first);
  });
});

describe('cashAlreadyStarted', () => {
  const zero = {
    cashSalesCents: '0',
    cashExpensesCents: '0',
    depositsCents: '0',
    repaymentsCents: '0',
    cashCorrectionsNetCents: '0',
    cashRefundsNetCents: '0',
  };

  it('is false for a fresh shop: every movement total is zero', () => {
    expect(cashAlreadyStarted({ movementTotals: zero })).toBe(false);
    expect(cashAlreadyStarted({})).toBe(false);
    expect(cashAlreadyStarted(undefined)).toBe(false);
  });

  it.each(['cashSalesCents', 'cashExpensesCents', 'depositsCents', 'repaymentsCents'])(
    'is true when %s is not zero',
    (key) => {
      expect(cashAlreadyStarted({ movementTotals: { ...zero, [key]: '500' } })).toBe(true);
    },
  );

  it('compares amounts numerically: "-0" and "00" are zero, a negative net is activity', () => {
    expect(cashAlreadyStarted({ movementTotals: { ...zero, cashCorrectionsNetCents: '-0' } })).toBe(
      false,
    );
    expect(
      cashAlreadyStarted({ movementTotals: { ...zero, cashCorrectionsNetCents: '-250' } }),
    ).toBe(true);
  });

  it('ignores values that are not exact integers instead of guessing', () => {
    expect(cashAlreadyStarted({ movementTotals: { ...zero, cashSalesCents: 'abc' } })).toBe(false);
  });

  it('does not treat a count-derived basis as cash activity: the server does not refuse for it', () => {
    // prior_count / carried_uncounted are basis sources, not movements, and the summary type no longer
    // even takes them into account.
    expect(cashAlreadyStarted({ movementTotals: zero })).toBe(false);
  });
});

describe('openingCashView with cash activity', () => {
  it('withdraws the form with the reason when cash has already started', () => {
    const view = openingCashView({
      readiness: { kind: 'loaded', recorded: false },
      session: { kind: 'state', state: 'OPEN', sessionId: 's' },
      cashStarted: true,
    });
    expect(view).toEqual({ kind: 'not_allowed', message: CASH_ALREADY_STARTED_MESSAGE });
  });

  it('an already-recorded opening amount still wins over everything', () => {
    expect(
      openingCashView({
        readiness: { kind: 'loaded', recorded: true },
        session: { kind: 'state', state: 'OPEN', sessionId: 's' },
        cashStarted: true,
      }),
    ).toEqual({ kind: 'recorded' });
  });
});
