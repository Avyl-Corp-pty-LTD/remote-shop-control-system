import { allowedRequestOrigin, redirectOrigin } from '../_shared/origin.ts';
import { supabaseApiKeys } from '../_shared/supabase-api-keys.mjs';
const corsHeadersBase = {
  'Access-Control-Allow-Headers': 'authorization, apikey, x-client-info, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  Vary: 'Origin',
};
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;

function json(status: number, body: Record<string, unknown>, origin: string) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeadersBase,
      'Access-Control-Allow-Origin': origin,
      'Content-Type': 'application/json; charset=utf-8',
    },
  });
}

function originEnvironment() {
  return {
    allowed: Deno.env.get('LUNA_ALLOWED_ORIGIN'),
    supabaseUrl: Deno.env.get('SUPABASE_URL'),
  };
}

function originAllowed(request: Request) {
  return allowedRequestOrigin(request.headers.get('origin'), originEnvironment());
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

type ApiError = { code: string };
type ApiResult = { data: unknown | null; error: ApiError | null };

async function rpc(
  url: string,
  serviceRole: string,
  name: string,
  args: Record<string, unknown>,
): Promise<ApiResult> {
  try {
    const response = await fetch(`${url.replace(/\/$/u, '')}/rest/v1/rpc/${name}`, {
      method: 'POST',
      headers: {
        apikey: serviceRole,
        ...(serviceRole.startsWith('sb_secret_') ? {} : { Authorization: `Bearer ${serviceRole}` }),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(args),
      signal: AbortSignal.timeout(20_000),
    });
    const value: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const code =
        isRecord(value) && typeof value.code === 'string' ? value.code : 'request_failed';
      return { data: null, error: { code } };
    }
    return { data: value, error: null };
  } catch {
    return { data: null, error: { code: 'request_failed' } };
  }
}

async function authPost(
  url: string,
  path: 'invite' | 'otp',
  apiKey: string,
  body: Record<string, unknown>,
  redirectTo: string,
): Promise<ApiResult> {
  try {
    const base = url.endsWith('/') ? url : `${url}/`;
    const endpoint = new URL(`auth/v1/${path}`, base);
    endpoint.searchParams.set('redirect_to', redirectTo);
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        apikey: apiKey,
        ...(apiKey.startsWith('sb_') ? {} : { Authorization: `Bearer ${apiKey}` }),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
    const value: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      // Auth reports a numeric `code` and the machine-readable reason in `error_code`.
      const code =
        isRecord(value) && typeof value.error_code === 'string'
          ? value.error_code
          : isRecord(value) && typeof value.code === 'string'
            ? value.code
            : isRecord(value) && typeof value.error === 'string'
              ? value.error
              : 'request_failed';
      return { data: null, error: { code } };
    }
    return { data: value, error: null };
  } catch {
    return { data: null, error: { code: 'request_failed' } };
  }
}

function returnedUserId(value: unknown): string | null {
  if (!isRecord(value)) return null;
  if (typeof value.id === 'string') return value.id;
  return isRecord(value.user) && typeof value.user.id === 'string' ? value.user.id : null;
}

async function firstOwnerStatus(url: string, serviceRole: string) {
  try {
    const response = await fetch(
      `${url.replace(/\/$/u, '')}/rest/v1/rpc/luna_first_owner_status_v1`,
      {
        method: 'POST',
        headers: {
          apikey: serviceRole,
          Authorization: `Bearer ${serviceRole}`,
          'Content-Type': 'application/json',
        },
        body: '{}',
      },
    );
    const value: unknown = await response.json();
    if (!response.ok) {
      const code =
        isRecord(value) && typeof value.code === 'string' ? value.code : 'request_failed';
      return { data: null, error: { code } };
    }
    return { data: value, error: null };
  } catch {
    return { data: null, error: { code: 'request_failed' } };
  }
}

function clientConfiguration() {
  const url = Deno.env.get('SUPABASE_URL');
  const { publishableKey: anon, secretKey: serviceRole } = supabaseApiKeys((name) =>
    Deno.env.get(name),
  );
  if (!url || !anon || !serviceRole) return null;
  return { url, anon, serviceRole };
}

async function audit(url: string, serviceRole: string, code: string) {
  const { error } = await rpc(url, serviceRole, 'luna_record_first_owner_attempt_v1', {
    p_event_code: code,
  });
  if (error) console.error('luna_registration_audit_failed', error.code ?? 'unknown');
}

// Mirrors the browser's validation. Display names are profile text only; they never
// carry authority and are bounded so they cannot bloat Auth metadata.
function normalizedFullName(value: string) {
  const name = value.normalize('NFC').replace(/\s+/gu, ' ').trim();
  if (name.length < 1 || name.length > 80 || /[\p{Cc}\p{Cf}<>]/u.test(name)) return null;
  return name;
}

type RegistrationGate = 'eligible' | 'recently_sent' | 'not_eligible' | 'closed' | 'rate_limited';

function gateOutcome(value: unknown): RegistrationGate | null {
  if (!isRecord(value) || typeof value.outcome !== 'string') return null;
  return ['eligible', 'recently_sent', 'not_eligible', 'closed', 'rate_limited'].includes(
    value.outcome,
  )
    ? (value.outcome as RegistrationGate)
    : null;
}

Deno.serve(async (request) => {
  const origin = originAllowed(request);
  if (!origin) return new Response('forbidden', { status: 403 });
  if (request.method === 'OPTIONS')
    return new Response('ok', {
      headers: { ...corsHeadersBase, 'Access-Control-Allow-Origin': origin },
    });
  if (request.method !== 'POST') return json(405, { error: 'method_not_allowed' }, origin);
  const configuration = clientConfiguration();
  if (!configuration) {
    return json(503, { state: 'unavailable' }, origin);
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json(400, { error: 'invalid_request' }, origin);
  }
  if (!isRecord(body) || typeof body.action !== 'string')
    return json(400, { error: 'invalid_request' }, origin);

  if (body.action === 'status' && Object.keys(body).length === 1) {
    const { data: statusValue, error: statusError } = await firstOwnerStatus(
      configuration.url,
      configuration.serviceRole,
    );
    if (statusError || !isRecord(statusValue) || typeof statusValue.status !== 'string') {
      console.error('luna_registration_status_failed', statusError?.code ?? 'invalid_response');
      return json(503, { state: 'unavailable' }, origin);
    }
    const initialized = statusValue.status === 'completed' || statusValue.status === 'disabled';
    return json(200, { state: initialized ? 'initialized' : 'available' }, origin);
  }

  // Registration carries no password: the browser sets it only after Auth has
  // verified control of the inbox, so a pre-registered password can never be used
  // to share the Owner account.
  if (
    body.action !== 'register' ||
    Object.keys(body).sort().join(',') !== 'action,email,fullName' ||
    typeof body.email !== 'string' ||
    typeof body.fullName !== 'string'
  ) {
    return json(400, { error: 'invalid_request' }, origin);
  }
  const email = body.email.trim().toLowerCase();
  const fullName = normalizedFullName(body.fullName);
  if (!emailPattern.test(email) || email.length > 254 || !fullName) {
    return json(400, { error: 'invalid_request' }, origin);
  }

  const { data: gateValue, error: gateError } = await rpc(
    configuration.url,
    configuration.serviceRole,
    'luna_begin_first_owner_registration_v1',
    { p_email: email },
  );
  const outcome = gateError ? null : gateOutcome(gateValue);
  if (!outcome) {
    console.error('luna_registration_gate_failed', gateError?.code ?? 'invalid_response');
    return json(503, { error: 'registration_unavailable' }, origin);
  }
  console.log('luna_first_owner_registration_attempt', JSON.stringify({ outcome }));
  if (outcome === 'closed') return json(200, { state: 'initialized' }, origin);
  if (outcome === 'rate_limited') return json(429, { error: 'rate_limited' }, origin);
  // Nothing is sent: the email accepted moments ago is still the one to use.
  if (outcome === 'recently_sent') return json(429, { error: 'recently_sent' }, origin);
  if (outcome === 'not_eligible') return json(403, { error: 'registration_not_permitted' }, origin);

  const redirectTo = `${redirectOrigin(origin, originEnvironment())}/auth/callback?flow=owner-registration`;
  const invite = () =>
    authPost(
      configuration.url,
      'invite',
      configuration.serviceRole,
      { email, data: { display_name: fullName } },
      redirectTo,
    );
  let { data: inviteData, error: inviteError } = await invite();
  if (inviteError && !['email_exists', 'over_email_send_rate_limit'].includes(inviteError.code)) {
    // Two simultaneous registrations race to create the same Auth user and the loser
    // fails inside Auth. The account now exists unverified, so one re-invite resends.
    await new Promise((resolve) => setTimeout(resolve, 400));
    ({ data: inviteData, error: inviteError } = await invite());
  }
  if (inviteError?.code === 'over_email_send_rate_limit') {
    console.log('luna_first_owner_verification_rate_limited');
    return json(429, { error: 'rate_limited' }, origin);
  }
  let invitedUserId = returnedUserId(inviteData);
  if (inviteError || !invitedUserId) {
    // Auth re-sends an invitation to an unconfirmed account but refuses an already
    // confirmed one ("email_exists"), e.g. an Owner who verified and then left
    // before creating the shop. Only then send a sign-in link to the same verified
    // address; it cannot create an account or grant a membership.
    const { data: existingUserId, error: lookupError } = await rpc(
      configuration.url,
      configuration.serviceRole,
      'luna_find_auth_user_v1',
      { p_email: email },
    );
    if (lookupError || typeof existingUserId !== 'string') {
      await audit(
        configuration.url,
        configuration.serviceRole,
        'first_owner_registration_delivery_failed',
      );
      console.error(
        'luna_first_owner_verification_delivery_failed',
        inviteError?.code ?? lookupError?.code ?? 'missing_user',
      );
      return json(503, { error: 'delivery_unavailable' }, origin);
    }
    const { error: resendError } = await authPost(
      configuration.url,
      'otp',
      configuration.anon,
      { email, create_user: false, data: {}, gotrue_meta_security: {} },
      redirectTo,
    );
    if (resendError) {
      await audit(
        configuration.url,
        configuration.serviceRole,
        'first_owner_registration_delivery_failed',
      );
      console.error(
        'luna_first_owner_verification_delivery_failed',
        resendError.code ?? 'otp_delivery_failed',
      );
      return json(
        resendError.code === 'over_email_send_rate_limit' ? 429 : 503,
        {
          error:
            resendError.code === 'over_email_send_rate_limit'
              ? 'rate_limited'
              : 'delivery_unavailable',
        },
        origin,
      );
    }
    invitedUserId = existingUserId;
  }
  const { error: bindError } = await rpc(
    configuration.url,
    configuration.serviceRole,
    'luna_bind_first_owner_auth_user_v1',
    { p_user_id: invitedUserId },
  );
  if (bindError)
    console.error('luna_first_owner_identity_bind_failed', bindError.code ?? 'unknown');
  return json(200, { state: 'verification_sent' }, origin);
});
