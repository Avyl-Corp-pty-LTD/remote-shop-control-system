import { describe, expect, it, vi } from 'vitest';
import { resolveCurrentSession } from './auth-session-adapter';

describe('Supabase auth session adapter', () => {
  it('distinguishes retryable refresh failure without fabricating a live session', async () => {
    const client = {
      auth: {
        getSession: vi.fn().mockResolvedValue({
          data: { session: null },
          error: new TypeError('network unavailable'),
        }),
      },
    };
    expect(await resolveCurrentSession(client as never)).toEqual({ kind: 'retryable_failure' });
  });

  it('classifies nonretryable auth failure as expired', async () => {
    const client = {
      auth: {
        getSession: vi.fn().mockResolvedValue({
          data: { session: null },
          error: { status: 400, message: 'refresh token rejected' },
        }),
      },
    };
    expect(await resolveCurrentSession(client as never)).toEqual({ kind: 'expired' });
  });
});
