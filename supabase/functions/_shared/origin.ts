// Which browser origins may call the public Edge Functions.
//
// Production: LUNA_ALLOWED_ORIGIN is the exact HTTPS application origin, or a comma-separated list of exact
// origins (for example the app and a staging copy). Nothing else is ever accepted.
//
// Local development: when the project's own API address is a local one (the CLI's internal host, localhost or a
// loopback address), any http://localhost:PORT or http://127.0.0.1:PORT origin is also accepted, so a developer
// can run the app on any free port without configuring anything. A hosted project's SUPABASE_URL is a public
// https address, so this branch is unreachable there; there is no environment flag that could turn it on by
// mistake.

const LOCAL_API_HOSTS = new Set([
  'kong',
  'host.docker.internal',
  'localhost',
  '127.0.0.1',
  '[::1]',
]);
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

export interface OriginEnvironment {
  readonly allowed?: string | null | undefined;
  readonly supabaseUrl?: string | null | undefined;
}

function toOrigin(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    return url.origin;
  } catch {
    return null;
  }
}

export function configuredOrigins(allowed: string | null | undefined): string[] {
  return (allowed ?? '')
    .split(',')
    .map((item) => toOrigin(item))
    .filter((item): item is string => item !== null);
}

export function isLocalDevelopment(supabaseUrl: string | null | undefined): boolean {
  try {
    return LOCAL_API_HOSTS.has(new URL(supabaseUrl ?? '').hostname);
  } catch {
    return false;
  }
}

/** The request's origin when it is permitted, otherwise null (the caller answers 403). */
export function allowedRequestOrigin(
  requestOrigin: string | null | undefined,
  environment: OriginEnvironment,
): string | null {
  const origin = toOrigin(requestOrigin);
  if (origin === null) return null;
  if (configuredOrigins(environment.allowed).includes(origin)) return origin;
  if (isLocalDevelopment(environment.supabaseUrl)) {
    const url = new URL(origin);
    if (url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname)) return origin;
  }
  return null;
}

/** Where emailed links should send the person back to: the configured origin, else (local only) the caller. */
export function redirectOrigin(
  permittedRequestOrigin: string,
  environment: OriginEnvironment,
): string {
  const configured = configuredOrigins(environment.allowed);
  if (configured.includes(permittedRequestOrigin)) return permittedRequestOrigin;
  return configured[0] ?? permittedRequestOrigin;
}
