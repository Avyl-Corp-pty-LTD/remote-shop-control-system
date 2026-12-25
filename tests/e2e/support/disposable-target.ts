import { localSupabaseEnvironment, requireLocalUrl } from '../../../scripts/local-supabase-env.mjs';

// INC-13.4-1 containment. Every E2E test that can write to a real database resolves its target
// here and nowhere else. The target is accepted only through the Sprint 13.3 isolation model
// (`localSupabaseEnvironment` → `requireDisposableSupabase`: pinned workdir and project, explicit
// disposable marker, approved ports, Docker labels and the live PostgreSQL system identifier).
// The extra checks below fail closed even if that model were bypassed. An environment variable
// name is never proof of isolation, and `supabase status` without the approved workdir (which
// resolves the preserved working RCSS project) is never used.

/** Ports of the preserved working RCSS stack (supabase/config.toml). Never a test target. */
export const WORKING_RCSS_PORTS: readonly string[] = ['54331', '54332'];
/** The only approved disposable endpoints (scripts/disposable-supabase-identity.mjs). */
export const DISPOSABLE_API_ORIGIN = 'http://127.0.0.1:54441';
export const DISPOSABLE_DB_PORT = '54442';

export interface VerifiedInternalE2EIdentity {
  readonly targetKind: 'internal';
  readonly apiPort: string;
  readonly dbPort: string;
  readonly apiHostIp: string;
  readonly dbHostIp: string;
  /** Docker Desktop all-interface publishing, acknowledged by the verified profile (host IP recorded as ''). */
  readonly allInterfaceBindings?: boolean;
  readonly database: string;
  readonly projectId: string;
  readonly workdir: string;
  readonly systemIdentifier: string;
}

/** Static target checks; throws before any network or database access. */
export function assertDisposableTargetShape(
  apiUrl: string,
  dbUrl: string,
  internalIdentity?: VerifiedInternalE2EIdentity,
): void {
  let api: URL;
  let db: URL;
  try {
    api = new URL(apiUrl);
    db = new URL(dbUrl);
  } catch {
    throw new Error('Refusing E2E target: API or database URL is malformed.');
  }
  for (const url of [api, db]) {
    if (/avyl/iu.test(url.hostname) || /supabase\.(co|com|in|net)$/iu.test(url.hostname))
      throw new Error('Refusing E2E target: hosted or AVYL endpoints are never test targets.');
    if (url.hostname !== '127.0.0.1')
      throw new Error('Refusing E2E target: only the loopback disposable stack is allowed.');
    if (WORKING_RCSS_PORTS.includes(url.port))
      throw new Error(
        'Refusing E2E target: the preserved working RCSS stack is never a test target.',
      );
  }
  const internal = internalIdentity?.targetKind === 'internal';
  const allowedApiOrigin = internal
    ? `http://127.0.0.1:${internalIdentity.apiPort}`
    : DISPOSABLE_API_ORIGIN;
  const allowedDbPort = internal ? internalIdentity.dbPort : DISPOSABLE_DB_PORT;
  const allowedDatabase = internal ? internalIdentity.database : 'postgres';
  if (
    (internal &&
      (!internalIdentity.projectId ||
        !internalIdentity.workdir ||
        !/^\d{10,20}$/u.test(internalIdentity.systemIdentifier) ||
        !(
          (internalIdentity.apiHostIp === '127.0.0.1' &&
            internalIdentity.dbHostIp === '127.0.0.1') ||
          (internalIdentity.allInterfaceBindings &&
            internalIdentity.apiHostIp === '' &&
            internalIdentity.dbHostIp === '')
        ))) ||
    api.origin !== allowedApiOrigin ||
    api.pathname !== '/' ||
    api.username ||
    api.password ||
    api.search ||
    api.hash
  )
    throw new Error('Refusing E2E target: API endpoint is not the approved disposable stack.');
  if (
    !['postgres:', 'postgresql:'].includes(db.protocol) ||
    db.port !== allowedDbPort ||
    db.pathname !== `/${allowedDatabase}` ||
    db.username !== 'postgres' ||
    db.search ||
    db.hash
  )
    throw new Error('Refusing E2E target: database endpoint is not the approved disposable stack.');
}

export interface DisposableE2ETarget {
  readonly apiUrl: string;
  readonly dbUrl: string;
  readonly projectId: string;
  readonly anonKey: string;
  readonly serviceRoleKey: string;
}

/**
 * Resolves and live-verifies the approved disposable target. Requires the explicit identity
 * injected by `scripts/with-disposable-supabase.mjs`; anything missing or mismatched throws.
 */
export function requireDisposableE2ETarget(): DisposableE2ETarget {
  const local = localSupabaseEnvironment();
  const apiUrl = requireLocalUrl(local.API_URL);
  const internalIdentity =
    local.E2E_TARGET_KIND === 'internal'
      ? {
          targetKind: 'internal' as const,
          apiPort: String(local.E2E_API_PORT),
          dbPort: String(local.E2E_DB_PORT),
          apiHostIp: String(local.E2E_API_HOST_IP),
          dbHostIp: String(local.E2E_DB_HOST_IP),
          allInterfaceBindings: local.E2E_ALL_INTERFACE_BINDINGS === 'true',
          database: String(local.E2E_DATABASE),
          projectId: String(local.E2E_PROJECT_ID),
          workdir: String(local.E2E_WORKDIR),
          systemIdentifier: String(local.E2E_SYSTEM_IDENTIFIER),
        }
      : undefined;
  assertDisposableTargetShape(apiUrl, String(local.DB_URL), internalIdentity);
  return {
    apiUrl,
    dbUrl: String(local.DB_URL),
    projectId: String(local.PROJECT_ID),
    anonKey: String(local.ANON_KEY),
    serviceRoleKey: String(local.SERVICE_ROLE_KEY),
  };
}
