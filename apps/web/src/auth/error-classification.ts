export type MembershipErrorKind = 'network' | 'auth' | 'authorization' | 'server';
export type SignInErrorKind =
  | 'offline'
  | 'invalid_credentials'
  | 'rate_limited'
  | 'server_error'
  | 'auth_error';

function codeOf(error: unknown): string | undefined {
  return error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
    ? error.code
    : undefined;
}

function statusOf(error: unknown): number | undefined {
  return error && typeof error === 'object' && 'status' in error && typeof error.status === 'number'
    ? error.status
    : undefined;
}

export function classifyMembershipError(error: unknown, online: boolean): MembershipErrorKind {
  const code = codeOf(error);
  if (
    !online ||
    error instanceof TypeError ||
    (error instanceof Error && /network|fetch|offline|connection|timeout/i.test(error.message))
  ) {
    return 'network';
  }
  if (code === 'PGRST301' || code === 'PGRST303') return 'auth';
  if (code === '42501' || statusOf(error) === 403) return 'authorization';
  return 'server';
}

export function classifySignInError(error: unknown, online: boolean): SignInErrorKind {
  const code = codeOf(error);
  const status = statusOf(error);
  if (
    !online ||
    error instanceof TypeError ||
    (error instanceof Error && /network|fetch|offline|connection|timeout/i.test(error.message))
  ) {
    return 'offline';
  }
  if (
    code === 'invalid_credentials' ||
    (status === 400 && /invalid login credentials/i.test(errorMessage(error)))
  ) {
    return 'invalid_credentials';
  }
  if (status === 429 || code === 'over_request_rate_limit' || code === 'too_many_requests') {
    return 'rate_limited';
  }
  if (status !== undefined && status >= 500) return 'server_error';
  return 'auth_error';
}

function errorMessage(error: unknown): string {
  return error &&
    typeof error === 'object' &&
    'message' in error &&
    typeof error.message === 'string'
    ? error.message
    : '';
}
