import { getSupabaseClient } from '../../data/remote/client';
import {
  authStepMessage,
  fetchRegistrationAvailability,
  type RegistrationAvailability,
} from './onboarding-client';

// Registration state that must survive React remounts while Auth signs the new
// Owner in.
//
// The password chosen on the registration form never leaves the browser until
// Auth has verified the email: it is held only in this module's memory and set
// with updateUser() from the verified session. It is never written to storage.
// A refresh deliberately loses it, and the Owner then chooses a password after
// verifying instead. Only the email and display name are kept in sessionStorage
// so the "Check your email" step survives a refresh.

export type PendingRegistration = { readonly email: string; readonly fullName: string };
type StepResult = { ok: true } | { ok: false; message: string };

const pendingStorageKey = 'luna.registration.pending';
let pendingPassword: { readonly email: string; readonly password: string } | null = null;
let completion: Promise<StepResult> | null = null;

export function readPendingRegistration(): PendingRegistration | null {
  try {
    const raw = sessionStorage.getItem(pendingStorageKey);
    if (!raw) return null;
    const value: unknown = JSON.parse(raw);
    if (
      value &&
      typeof value === 'object' &&
      'email' in value &&
      'fullName' in value &&
      typeof value.email === 'string' &&
      typeof value.fullName === 'string'
    )
      return { email: value.email, fullName: value.fullName };
  } catch {
    // Storage can be unavailable in private browsing; the flow still works in memory.
  }
  return null;
}

export function writePendingRegistration(value: PendingRegistration | null) {
  try {
    if (value) sessionStorage.setItem(pendingStorageKey, JSON.stringify(value));
    else sessionStorage.removeItem(pendingStorageKey);
  } catch {
    // See readPendingRegistration.
  }
}

export function rememberPassword(email: string, password: string) {
  pendingPassword = { email, password };
}

export function rememberedPassword(email: string): string | null {
  return pendingPassword?.email === email ? pendingPassword.password : null;
}

export function clearRegistration() {
  writePendingRegistration(null);
  pendingPassword = null;
  completion = null;
}

export async function setAccountPassword(
  password: string,
  displayName?: string,
): Promise<StepResult> {
  const client = getSupabaseClient();
  if (client.kind !== 'ready')
    return { ok: false, message: 'LUNA isn’t configured on this device.' };
  try {
    const { error } = await client.client.auth.updateUser({
      password,
      ...(displayName ? { data: { display_name: displayName } } : {}),
    });
    // Re-entering the password the account already has is a success, not an error.
    if (!error || error.code === 'same_password') return { ok: true };
    return { ok: false, message: authStepMessage(error) };
  } catch {
    return { ok: false, message: authStepMessage({ code: 'request_timeout', status: 503 }) };
  }
}

/** Sets the remembered password once, even if several components mount during sign-in. */
export function completeRegistrationOnce(
  password: string,
  displayName?: string,
): Promise<StepResult> {
  completion ??= setAccountPassword(password, displayName).then((result) => {
    if (!result.ok) completion = null;
    return result;
  });
  return completion;
}

// Public availability, cached briefly so repeat visits stay fast.
let availabilityCache: { value: RegistrationAvailability; expiresAt: number } | null = null;
let availabilityInFlight: Promise<RegistrationAvailability> | null = null;

export function getRegistrationAvailability(): Promise<RegistrationAvailability> {
  if (availabilityCache && availabilityCache.expiresAt > Date.now())
    return Promise.resolve(availabilityCache.value);
  const client = getSupabaseClient();
  if (client.kind !== 'ready') return Promise.reject(new Error('configuration'));
  availabilityInFlight ??= fetchRegistrationAvailability(client.client)
    .then((value) => {
      availabilityCache = { value, expiresAt: Date.now() + 60_000 };
      return value;
    })
    .finally(() => {
      availabilityInFlight = null;
    });
  return availabilityInFlight;
}

export function markRegistrationClosed() {
  availabilityCache = { value: 'initialized', expiresAt: Date.now() + 60_000 };
}

/** Test seam: resets module memory between tests. */
export function resetRegistrationSessionForTests() {
  clearRegistration();
  availabilityCache = null;
  availabilityInFlight = null;
}

/** Full page load so startup re-reads the new session and membership from scratch. */
export function hardNavigate(path: '/first-run/shop' | '/owner' | '/worker') {
  window.location.replace(path);
}
