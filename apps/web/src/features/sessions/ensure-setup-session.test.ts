import { describe, expect, it, vi } from 'vitest';
import { ensureSetupSession, setupSessionAvailability } from './ensure-setup-session';

type Input = Parameters<typeof ensureSetupSession>[0];

function shop(overrides: Partial<Input> = {}, row: unknown = { id: 'new-session', state: 'open' }) {
  const runAsync = vi.fn().mockResolvedValue(row);
  const input = {
    session: null,
    stale: false,
    loading: false,
    isOnline: true,
    runAsync,
    ...overrides,
  } as unknown as Input;
  return { input, runAsync };
}
const session = (state: string) => ({ id: 's1', state }) as never;

describe('ensureSetupSession', () => {
  it.each(['open', 'active'])('reuses a %s session without opening another', async (state) => {
    const { input, runAsync } = shop({ session: session(state) });
    expect(await ensureSetupSession(input)).toEqual({ ok: true, sessionId: 's1', opened: false });
    expect(runAsync).not.toHaveBeenCalled();
  });

  it('opens a not-yet-trading session when the shop has none, and never starts trading', async () => {
    const { input, runAsync } = shop();
    expect(await ensureSetupSession(input)).toEqual({
      ok: true,
      sessionId: 'new-session',
      opened: true,
    });
    expect(runAsync).toHaveBeenCalledTimes(1);
    expect(runAsync).toHaveBeenCalledWith('open');
  });

  it('never touches a closing session', async () => {
    const { input, runAsync } = shop({ session: session('closing') });
    const result = await ensureSetupSession(input);
    expect(result).toMatchObject({ ok: false, reason: 'closing' });
    expect(runAsync).not.toHaveBeenCalled();
  });

  it('opens nothing offline or from a stale or unloaded status', async () => {
    for (const [override, reason] of [
      [{ isOnline: false }, 'offline'],
      [{ stale: true }, 'unavailable'],
      [{ loading: true }, 'unavailable'],
    ] as const) {
      const { input, runAsync } = shop(override);
      expect(await ensureSetupSession(input)).toMatchObject({ ok: false, reason });
      expect(runAsync).not.toHaveBeenCalled();
    }
  });

  it('does not reuse a stale open session as current', async () => {
    const { input, runAsync } = shop({ session: session('open'), stale: true });
    expect(await ensureSetupSession(input)).toMatchObject({ ok: false, reason: 'unavailable' });
    expect(runAsync).not.toHaveBeenCalled();
  });

  it('reports a failed or malformed open instead of claiming success', async () => {
    const failing = shop();
    failing.runAsync.mockRejectedValue(new Error('session_already_open'));
    expect(await ensureSetupSession(failing.input)).toMatchObject({ ok: false, reason: 'failed' });
    for (const row of [null, {}, { id: 'x', state: 'closed' }, { id: 5, state: 'open' }])
      expect(await ensureSetupSession(shop({}, row).input)).toMatchObject({
        ok: false,
        reason: 'failed',
      });
  });
});

describe('setupSessionAvailability', () => {
  const base = { stale: false, loading: false };
  it.each([
    ['open', 'current'],
    ['active', 'current'],
    ['closing', 'unavailable'],
    ['closed', 'none'],
  ] as const)('a %s session is %s', (state, expected) => {
    expect(setupSessionAvailability({ ...base, session: { id: 's', state } as never })).toBe(
      expected,
    );
  });
  it('no session means one can be opened for setup', () => {
    expect(setupSessionAvailability({ ...base, session: null as never })).toBe('none');
  });
  it('a stale or loading status is never treated as usable', () => {
    const session = { id: 's', state: 'open' } as never;
    expect(setupSessionAvailability({ ...base, stale: true, session })).toBe('unavailable');
    expect(setupSessionAvailability({ ...base, loading: true, session })).toBe('unavailable');
  });
});
