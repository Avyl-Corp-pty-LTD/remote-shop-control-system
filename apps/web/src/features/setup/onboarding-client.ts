import {
  FunctionsFetchError,
  FunctionsHttpError,
  type SupabaseClient,
} from '@supabase/supabase-js';
import type { Database, Json } from '../../data/remote/database.types';

export type ShopCreationResult = {
  ok: true;
  shopId: string;
  membershipId: string;
  shopName: string;
  replayed: boolean;
};

function isRecord(value: Json | undefined): value is { [key: string]: Json | undefined } {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const shopCreationMessages: Record<string, string> = {
  bootstrap_closed: 'This LUNA workspace has already been set up. Sign in to continue.',
  bootstrap_unavailable:
    'Shop setup is no longer available for this account. Contact the person who set up LUNA for you.',
  bootstrap_identity_mismatch:
    'This account can’t set up a shop here. Sign in with the account you created for LUNA.',
  not_authorized: 'Your session has ended. Sign in again to continue.',
  invalid_shop_name: 'Enter a shop name between 1 and 120 characters.',
};

/** Turns a shop-creation failure into wording an Owner can act on. Never shows backend codes. */
export function shopCreationMessage(
  error: { message?: string | undefined; code?: string | undefined } | null,
): string {
  const key = error?.message?.trim() ?? '';
  if (shopCreationMessages[key]) return shopCreationMessages[key];
  // A platform prerequisite of the closing regime failed (for example a role timeout). The installer can see the exact
  // item in the deployment readiness report; the Owner only needs to know to ask them, never a database message.
  if (/capabilities_incomplete|timeout_contract_incomplete/i.test(key))
    return 'LUNA isn’t fully set up on this system yet, so your shop can’t be created. Contact the person who installed LUNA.';
  if (typeof navigator !== 'undefined' && !navigator.onLine)
    return 'You’re offline. Connect to the internet and try again.';
  if (/network|fetch|timeout/i.test(key))
    return 'LUNA couldn’t be reached. Check your connection and try again.';
  return 'Your shop wasn’t created. Please try again.';
}

export async function createFirstShop(
  client: SupabaseClient<Database>,
  name: string,
  requestId: string,
): Promise<ShopCreationResult> {
  const { data, error } = await client.rpc('luna_create_first_owner_shop_v1', {
    p_shop_name: name,
    p_request_id: requestId,
  });
  if (error) throw new Error(shopCreationMessage(error));
  if (isRecord(data) && data.ok === false)
    throw new Error(shopCreationMessage({ message: 'bootstrap_closed' }));
  if (
    !isRecord(data) ||
    data.ok !== true ||
    typeof data.shopId !== 'string' ||
    typeof data.membershipId !== 'string' ||
    typeof data.shopName !== 'string'
  ) {
    throw new Error('The shop setup response could not be verified. Try again.');
  }
  return {
    ok: true,
    shopId: data.shopId,
    membershipId: data.membershipId,
    shopName: data.shopName,
    replayed: data.replayed === true,
  };
}

export function newRequestId(): string {
  return crypto.randomUUID();
}

// ---------------------------------------------------------------------------
// First-Owner registration

export type RegistrationAvailability = 'available' | 'initialized';

export type RegistrationResult =
  | { readonly kind: 'verification_sent' }
  | { readonly kind: 'initialized' }
  | { readonly kind: 'not_permitted' }
  | { readonly kind: 'rate_limited' }
  | { readonly kind: 'recently_sent' }
  | { readonly kind: 'delivery_failed' }
  | { readonly kind: 'offline' }
  | { readonly kind: 'unavailable' };

type RegistrationClient = Pick<SupabaseClient<Database>, 'functions'>;

async function invokeRegistration(
  client: RegistrationClient,
  body: Record<string, string>,
): Promise<{ status: number; data: Record<string, unknown> | null } | 'offline'> {
  const { data, error } = await client.functions.invoke('owner-bootstrap', { body });
  if (!error) {
    return {
      status: 200,
      data: data && typeof data === 'object' ? (data as Record<string, unknown>) : null,
    };
  }
  if (error instanceof FunctionsHttpError) {
    const response = error.context as Response;
    const payload: unknown = await response.json().catch(() => null);
    return {
      status: response.status,
      data: payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : null,
    };
  }
  if (
    error instanceof FunctionsFetchError ||
    (typeof navigator !== 'undefined' && !navigator.onLine)
  )
    return 'offline';
  return { status: 503, data: null };
}

export async function fetchRegistrationAvailability(
  client: RegistrationClient,
): Promise<RegistrationAvailability> {
  const result = await invokeRegistration(client, { action: 'status' });
  if (result === 'offline') throw new Error('offline');
  if (result.status !== 200) throw new Error('unavailable');
  return result.data?.state === 'initialized' ? 'initialized' : 'available';
}

export async function requestOwnerRegistration(
  client: RegistrationClient,
  fullName: string,
  email: string,
): Promise<RegistrationResult> {
  const result = await invokeRegistration(client, { action: 'register', fullName, email });
  if (result === 'offline') return { kind: 'offline' };
  const { status, data } = result;
  if (status === 200 && data?.state === 'verification_sent') return { kind: 'verification_sent' };
  if (status === 200 && data?.state === 'initialized') return { kind: 'initialized' };
  if (status === 403) return { kind: 'not_permitted' };
  if (status === 429 && data?.error === 'recently_sent') return { kind: 'recently_sent' };
  if (status === 429) return { kind: 'rate_limited' };
  if (status === 503 && data?.error === 'delivery_unavailable') return { kind: 'delivery_failed' };
  return { kind: 'unavailable' };
}

export const registrationMessages: Record<
  Exclude<RegistrationResult['kind'], 'verification_sent'>,
  string
> = {
  initialized: 'LUNA is already set up here. Sign in with your account to continue.',
  not_permitted:
    'We can’t create an account with this email address. Check it’s typed correctly, or contact the person who set up LUNA for you.',
  rate_limited: 'Too many attempts. Please wait a few minutes and try again.',
  recently_sent:
    'We’ve just sent you a verification email. Check your inbox, or try again in a minute.',
  delivery_failed:
    'We couldn’t send your verification email just now. Please try again in a few minutes.',
  offline: 'You’re offline. Connect to the internet and try again.',
  unavailable: 'LUNA is temporarily unavailable. Please try again shortly.',
};

// ---------------------------------------------------------------------------
// Form validation shared by registration, password setup and sign-in.

export const passwordMinLength = 10;
export const passwordMaxLength = 72;
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;

export function validateFullName(value: string): string | null {
  const name = value.replace(/\s+/gu, ' ').trim();
  if (!name) return 'Enter your full name.';
  if (name.length > 80) return 'Use 80 characters or fewer.';
  if (/[\p{Cc}\p{Cf}<>]/u.test(name)) return 'Use letters, spaces and ordinary punctuation only.';
  return null;
}

export function validateEmail(value: string): string | null {
  const email = value.trim();
  if (!email) return 'Enter your email address.';
  if (email.length > 254 || !emailPattern.test(email))
    return 'Enter a valid email address, like name@example.com.';
  return null;
}

export function validateNewPassword(value: string): string | null {
  if (!value) return 'Create a password.';
  if (value.length < passwordMinLength) return `Use at least ${passwordMinLength} characters.`;
  if (new TextEncoder().encode(value).length > passwordMaxLength)
    return 'Use 72 characters or fewer.';
  return null;
}

export function validatePasswordConfirmation(
  password: string,
  confirmation: string,
): string | null {
  if (!confirmation) return 'Confirm your password.';
  return password === confirmation ? null : 'Your passwords don’t match.';
}

export function validateVerificationCode(value: string): string | null {
  const code = value.replace(/\s+/gu, '');
  if (!code) return 'Enter the code from your email.';
  return /^\d{6,10}$/u.test(code) ? null : 'Enter the code exactly as it appears in the email.';
}

/**
 * LUNA deliberately discards a newly arrived sign-in when the browser still holds a different
 * account's device data (shared-tablet protection). The user must hear that, not a generic error.
 */
export const OTHER_ACCOUNT_ON_DEVICE_MESSAGE =
  'This browser is still holding a different LUNA account, so this step can’t continue. Sign out of that account, or open your link in a private window, then use the link again.';

/** Maps Auth errors from code verification and password updates to plain language. */
export function authStepMessage(error: {
  name?: string | undefined;
  code?: string | undefined;
  status?: number | undefined;
  message?: string | undefined;
}): string {
  const code = error.code ?? '';
  if (typeof navigator !== 'undefined' && !navigator.onLine)
    return 'You’re offline. Connect to the internet and try again.';
  if (error.name === 'AuthSessionMissingError' || /auth session missing/i.test(error.message ?? ''))
    return OTHER_ACCOUNT_ON_DEVICE_MESSAGE;
  if (code === 'weak_password')
    return 'Choose a stronger password. Avoid common words and use at least 10 characters.';
  if (error.status === 429 || code.startsWith('over_'))
    return 'Too many attempts. Please wait a few minutes and try again.';
  if (code === 'session_not_found' || code === 'session_expired' || error.status === 401)
    return 'Your session has ended. Start again from the LUNA home page.';
  if ((error.status ?? 0) >= 500 || code === 'request_timeout')
    return 'LUNA is temporarily unavailable. Please try again shortly.';
  if (code === 'otp_expired' || /expired|invalid/i.test(error.message ?? ''))
    return 'That code is incorrect or has expired. Check your latest email, or send a new one.';
  return 'Something went wrong. Please try again.';
}
