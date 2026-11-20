import { describe, expect, it, vi } from 'vitest';
import {
  FunctionsFetchError,
  FunctionsHttpError,
  type SupabaseClient,
} from '@supabase/supabase-js';
import type { Database } from '../../data/remote/database.types';
import {
  authStepMessage,
  OTHER_ACCOUNT_ON_DEVICE_MESSAGE,
  createFirstShop,
  registrationMessages,
  requestOwnerRegistration,
  shopCreationMessage,
  validateEmail,
  validateFullName,
  validateNewPassword,
  validatePasswordConfirmation,
  validateVerificationCode,
} from './onboarding-client';

function clientFor(result: { data: unknown; error: { message: string } | null }) {
  return { rpc: vi.fn().mockResolvedValue(result) } as unknown as SupabaseClient<Database>;
}

describe('createFirstShop', () => {
  it('accepts only the canonical shop id returned by the server', async () => {
    const client = clientFor({
      data: {
        ok: true,
        shopId: 'shop-1',
        membershipId: 'membership-1',
        shopName: 'Corner Shop',
        replayed: false,
      },
      error: null,
    });
    await expect(createFirstShop(client, 'Corner Shop', 'request-1')).resolves.toEqual({
      ok: true,
      shopId: 'shop-1',
      membershipId: 'membership-1',
      shopName: 'Corner Shop',
      replayed: false,
    });
    expect(client.rpc).toHaveBeenCalledWith('luna_create_first_owner_shop_v1', {
      p_shop_name: 'Corner Shop',
      p_request_id: 'request-1',
    });
  });

  it('does not claim success from an incomplete server response', async () => {
    await expect(
      createFirstShop(clientFor({ data: { ok: true }, error: null }), 'Corner Shop', 'request-1'),
    ).rejects.toThrow('could not be verified');
  });

  it('turns backend rejection into plain language without exposing the code', async () => {
    const attempt = createFirstShop(
      clientFor({ data: null, error: { message: 'bootstrap_closed' } }),
      'Corner Shop',
      'request-1',
    );
    await expect(attempt).rejects.toThrow('already been set up');
    await expect(attempt).rejects.not.toThrow('bootstrap_closed');
  });

  it.each([
    'sprint13_3_capabilities_incomplete',
    'closing_regime_capabilities_incomplete',
    'sprint13_3_finite_timeout_contract_incomplete',
  ])('explains a failed platform prerequisite (%s) without a database message', (code) => {
    const text = shopCreationMessage({ message: code });
    expect(text).toContain('isn’t fully set up on this system');
    expect(text).toContain('Contact the person who installed LUNA');
    expect(text).not.toContain(code);
  });

  it('never shows an unknown backend code', () => {
    expect(shopCreationMessage({ message: 'XX000 internal_assertion' })).toBe(
      'Your shop wasn’t created. Please try again.',
    );
  });
});

function functionsClient(
  outcome: { data: unknown; error: null } | { status: number; body: unknown } | { network: true },
) {
  const invoke = vi.fn(async () => {
    if ('data' in outcome) return outcome;
    if ('network' in outcome) return { data: null, error: new FunctionsFetchError('fetch failed') };
    return {
      data: null,
      error: new FunctionsHttpError(
        new Response(JSON.stringify(outcome.body), { status: outcome.status }),
      ),
    };
  });
  return {
    client: { functions: { invoke } } as unknown as Pick<SupabaseClient<Database>, 'functions'>,
    invoke,
  };
}

describe('requestOwnerRegistration', () => {
  it('sends only the name and email; the password never leaves the browser', async () => {
    const { client, invoke } = functionsClient({
      data: { state: 'verification_sent' },
      error: null,
    });
    await expect(
      requestOwnerRegistration(client, 'Thandi Mokoena', 'owner@example.test'),
    ).resolves.toEqual({
      kind: 'verification_sent',
    });
    expect(invoke).toHaveBeenCalledWith('owner-bootstrap', {
      body: { action: 'register', fullName: 'Thandi Mokoena', email: 'owner@example.test' },
    });
  });

  it.each([
    [{ status: 403, body: { error: 'registration_not_permitted' } }, 'not_permitted'],
    [{ status: 429, body: { error: 'rate_limited' } }, 'rate_limited'],
    [{ status: 429, body: { error: 'recently_sent' } }, 'recently_sent'],
    [{ status: 503, body: { error: 'delivery_unavailable' } }, 'delivery_failed'],
    [{ status: 503, body: { error: 'registration_unavailable' } }, 'unavailable'],
    [{ status: 500, body: null }, 'unavailable'],
    [{ network: true as const }, 'offline'],
  ])('maps %j to %s', async (outcome, kind) => {
    const { client } = functionsClient(outcome);
    await expect(requestOwnerRegistration(client, 'A Owner', 'a@example.test')).resolves.toEqual({
      kind,
    });
  });

  it('treats an initialized deployment as closed, not as a sent email', async () => {
    const { client } = functionsClient({ data: { state: 'initialized' }, error: null });
    await expect(requestOwnerRegistration(client, 'A Owner', 'a@example.test')).resolves.toEqual({
      kind: 'initialized',
    });
  });

  it('never claims an email was sent without the server confirming it', async () => {
    const { client } = functionsClient({ data: { state: 'something_else' }, error: null });
    await expect(requestOwnerRegistration(client, 'A Owner', 'a@example.test')).resolves.toEqual({
      kind: 'unavailable',
    });
  });

  it('every failure has plain-language copy', () => {
    for (const message of Object.values(registrationMessages)) {
      expect(message).not.toMatch(/[a-z]+_[a-z]+/u);
    }
  });
});

describe('registration validation', () => {
  it('validates name, email, password and confirmation', () => {
    expect(validateFullName('  ')).toBe('Enter your full name.');
    expect(validateFullName('Thandi <script>')).toMatch(/ordinary punctuation/u);
    expect(validateFullName('Thandi Mokoena')).toBeNull();
    expect(validateEmail('owner@')).toMatch(/valid email/u);
    expect(validateEmail(' owner@example.test ')).toBeNull();
    expect(validateNewPassword('short')).toBe('Use at least 10 characters.');
    expect(validateNewPassword('x'.repeat(73))).toBe('Use 72 characters or fewer.');
    expect(validateNewPassword('long enough password')).toBeNull();
    expect(validatePasswordConfirmation('long enough password', 'long enough passw0rd')).toBe(
      'Your passwords don’t match.',
    );
    expect(validatePasswordConfirmation('long enough password', 'long enough password')).toBeNull();
    expect(validateVerificationCode('12 34 56')).toBeNull();
    expect(validateVerificationCode('12ab56')).toMatch(/exactly/u);
  });

  it('maps Auth step failures to plain language', () => {
    expect(authStepMessage({ code: 'otp_expired', status: 403 })).toMatch(
      /incorrect or has expired/u,
    );
    expect(authStepMessage({ code: 'weak_password', status: 422 })).toMatch(/stronger password/u);
    // A discarded session must say why, not "Something went wrong".
    expect(authStepMessage({ name: 'AuthSessionMissingError', status: 400 })).toBe(
      OTHER_ACCOUNT_ON_DEVICE_MESSAGE,
    );
    expect(authStepMessage({ message: 'Auth session missing!' })).toBe(
      OTHER_ACCOUNT_ON_DEVICE_MESSAGE,
    );
    expect(authStepMessage({ code: 'over_request_rate_limit', status: 429 })).toMatch(/Too many/u);
    expect(authStepMessage({ code: 'session_not_found', status: 403 })).toMatch(
      /session has ended/u,
    );
    expect(authStepMessage({ code: 'request_timeout', status: 504 })).toMatch(
      /temporarily unavailable/u,
    );
  });
});
