import { describe, expect, it } from 'vitest';
import { classifyMembershipError, classifySignInError } from './error-classification';

describe('auth and membership error classification', () => {
  it.each(['PGRST301', 'PGRST303'])('classifies %s as an ended authentication session', (code) => {
    expect(classifyMembershipError({ code, message: 'JWT invalid' }, true)).toBe('auth');
  });

  it('keeps network failures separate from authentication failures', () => {
    expect(classifyMembershipError(new TypeError('Failed to fetch'), true)).toBe('network');
    expect(classifyMembershipError({ code: 'PGRST301' }, false)).toBe('network');
  });

  it('does not classify permission denial as an authentication failure', () => {
    expect(classifyMembershipError({ code: '42501', message: 'permission denied' }, true)).toBe(
      'authorization',
    );
  });

  it('leaves unexpected PostgREST failures retryable', () => {
    expect(classifyMembershipError({ code: 'XX000', status: 500 }, true)).toBe('server');
  });

  it('distinguishes invalid credentials, rate limits, server errors, and other auth errors', () => {
    expect(classifySignInError({ code: 'invalid_credentials', status: 400 }, true)).toBe(
      'invalid_credentials',
    );
    expect(classifySignInError({ code: 'over_request_rate_limit', status: 429 }, true)).toBe(
      'rate_limited',
    );
    expect(classifySignInError({ status: 503, message: 'service unavailable' }, true)).toBe(
      'server_error',
    );
    expect(classifySignInError({ status: 400, message: 'email not confirmed' }, true)).toBe(
      'auth_error',
    );
  });
});
