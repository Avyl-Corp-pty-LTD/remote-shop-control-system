import { afterEach, describe, expect, it } from 'vitest';
import {
  assertDisposableTargetShape,
  requireDisposableE2ETarget,
} from '../../../../tests/e2e/support/disposable-target';

// INC-13.4-1 containment: the E2E isolation guard fails closed for every non-disposable target.
// These cases are static (no Docker, no database access); the live identity check is exercised
// by every guarded run through scripts/with-disposable-supabase.mjs.

const DISPOSABLE_DB = 'postgresql://postgres:postgres@127.0.0.1:54442/postgres';
const SYSID = '7699522281859637286';
const internalIdentity = {
  targetKind: 'internal' as const,
  apiPort: '56541',
  dbPort: '56542',
  apiHostIp: '127.0.0.1',
  dbHostIp: '127.0.0.1',
  database: 'postgres',
  projectId: 'rcss-s14-internal-luna-s4e-20261106',
  workdir: '/Users/siyazingcaqithi/Documents/rcss-disposables/rcss-s14-internal-luna-s4e-20261106',
  systemIdentifier: '7705074590826975270',
};
const approvedEnv: Record<string, string> = {
  RCSS_TEST_WORKDIR: '/tmp/rcss-sprint133-replay-20261021-2',
  RCSS_TEST_PROJECT_ID: 'rcss-sprint133-replay-20261021',
  RCSS_TEST_DISPOSABLE_MARKER: `RCSS-DISPOSABLE:rcss-sprint133-replay-20261021:${SYSID}`,
  RCSS_TEST_API_URL: 'http://127.0.0.1:54441',
  RCSS_TEST_DB_URL: DISPOSABLE_DB,
  RCSS_TEST_DB_SYSTEM_IDENTIFIER: SYSID,
  RCSS_TEST_API_PORT: '54441',
  RCSS_TEST_DB_PORT: '54442',
};
/** Sets the disposable identity environment with `overrides`; validation runs before any I/O. */
function guardWith(overrides: Record<string, string>) {
  for (const [key, value] of Object.entries({ ...approvedEnv, ...overrides }))
    process.env[key] = value;
  return () => requireDisposableE2ETarget();
}
const TEST_KEYS = [
  'RCSS_TEST_WORKDIR',
  'RCSS_TEST_PROJECT_ID',
  'RCSS_TEST_DISPOSABLE_MARKER',
  'RCSS_TEST_API_URL',
  'RCSS_TEST_DB_URL',
  'RCSS_TEST_DB_SYSTEM_IDENTIFIER',
  'RCSS_TEST_API_PORT',
  'RCSS_TEST_DB_PORT',
  'RCSS_INTERNAL_TEST_PROFILE',
];
const saved = Object.fromEntries(TEST_KEYS.map((key) => [key, process.env[key]]));
afterEach(() => {
  for (const key of TEST_KEYS)
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
});

describe('E2E disposable target guard (INC-13.4-1)', () => {
  it('accepts only the approved disposable endpoints by shape', () => {
    expect(() =>
      assertDisposableTargetShape('http://127.0.0.1:54441', DISPOSABLE_DB),
    ).not.toThrow();
  });

  it('accepts the internal target endpoint only with verified profile identity metadata', () => {
    expect(() =>
      assertDisposableTargetShape(
        'http://127.0.0.1:56541',
        'postgresql://postgres:postgres@127.0.0.1:56542/postgres',
        internalIdentity,
      ),
    ).not.toThrow();
    expect(() =>
      assertDisposableTargetShape(
        'http://127.0.0.1:56541',
        'postgresql://postgres:postgres@127.0.0.1:56542/postgres',
      ),
    ).toThrow(/approved disposable/u);
  });

  it('rejects the preserved working RCSS stack', () => {
    expect(() =>
      assertDisposableTargetShape(
        'http://127.0.0.1:54331',
        'postgresql://postgres:postgres@127.0.0.1:54332/postgres',
      ),
    ).toThrow(/working RCSS/u);
    expect(
      guardWith({ RCSS_TEST_API_URL: 'http://127.0.0.1:54331', RCSS_TEST_API_PORT: '54331' }),
    ).toThrow(/Refusing test target/u);
    expect(
      guardWith({
        RCSS_TEST_DB_URL: 'postgresql://postgres:postgres@127.0.0.1:54332/postgres',
        RCSS_TEST_DB_PORT: '54332',
      }),
    ).toThrow(/Refusing test target/u);
  });

  it('rejects AVYL and hosted endpoints', () => {
    for (const host of [
      'https://avyl.example.com',
      'https://abcdefgh.supabase.co',
      'https://api.avyl.co.za',
    ])
      expect(() => assertDisposableTargetShape(host, DISPOSABLE_DB)).toThrow(/hosted or AVYL/u);
    expect(() =>
      assertDisposableTargetShape(
        'http://127.0.0.1:54441',
        'postgresql://postgres:postgres@db.abcdefgh.supabase.co:5432/postgres',
      ),
    ).toThrow(/hosted or AVYL/u);
  });

  it('rejects a non-loopback or wrong-port endpoint', () => {
    expect(() => assertDisposableTargetShape('http://10.0.0.5:54441', DISPOSABLE_DB)).toThrow(
      /loopback/u,
    );
    expect(() => assertDisposableTargetShape('http://127.0.0.1:54321', DISPOSABLE_DB)).toThrow(
      /not the approved disposable/u,
    );
    expect(() =>
      assertDisposableTargetShape(
        'http://127.0.0.1:54441',
        'postgresql://postgres:postgres@127.0.0.1:5432/postgres',
      ),
    ).toThrow(/not the approved disposable/u);
    expect(() =>
      assertDisposableTargetShape(
        'http://127.0.0.1:56541',
        'postgresql://postgres:postgres@127.0.0.1:56542/postgres',
        { ...internalIdentity, apiPort: '56543' },
      ),
    ).toThrow(/not the approved disposable/u);
    expect(() =>
      assertDisposableTargetShape(
        'http://127.0.0.1:56541',
        'postgresql://postgres:postgres@127.0.0.1:56543/postgres',
        internalIdentity,
      ),
    ).toThrow(/not the approved disposable/u);
  });

  it('rejects internal profile bindings published on wildcard interfaces', () => {
    expect(() =>
      assertDisposableTargetShape(
        'http://127.0.0.1:56541',
        'postgresql://postgres:postgres@127.0.0.1:56542/postgres',
        { ...internalIdentity, apiHostIp: '', dbHostIp: '' },
      ),
    ).toThrow(/not the approved disposable/u);
  });

  it('accepts Docker Desktop all-interface publishing only when the verified profile acknowledged it', () => {
    const api = 'http://127.0.0.1:56541';
    const db = 'postgresql://postgres:postgres@127.0.0.1:56542/postgres';
    const wildcard = { ...internalIdentity, apiHostIp: '', dbHostIp: '' };
    expect(() =>
      assertDisposableTargetShape(api, db, { ...wildcard, allInterfaceBindings: true }),
    ).not.toThrow();
    expect(() =>
      assertDisposableTargetShape(api, db, { ...wildcard, allInterfaceBindings: false }),
    ).toThrow(/not the approved disposable/u);
    // Mixed or non-empty non-loopback host IPs are never accepted, acknowledged or not.
    expect(() =>
      assertDisposableTargetShape(api, db, {
        ...wildcard,
        dbHostIp: '127.0.0.1',
        allInterfaceBindings: true,
      }),
    ).toThrow(/not the approved disposable/u);
    expect(() =>
      assertDisposableTargetShape(api, db, {
        ...wildcard,
        apiHostIp: '0.0.0.0',
        allInterfaceBindings: true,
      }),
    ).toThrow(/not the approved disposable/u);
    // The target URLs themselves must still be loopback.
    expect(() =>
      assertDisposableTargetShape('http://192.168.1.5:56541', db, {
        ...wildcard,
        allInterfaceBindings: true,
      }),
    ).toThrow(/loopback/u);
  });

  it('rejects malformed paths, credentials, query strings, and incomplete profile metadata', () => {
    expect(() =>
      assertDisposableTargetShape(
        'http://127.0.0.1:56541/unrelated',
        'postgresql://postgres:postgres@127.0.0.1:56542/postgres',
        internalIdentity,
      ),
    ).toThrow(/not the approved disposable/u);
    expect(() =>
      assertDisposableTargetShape(
        'http://127.0.0.1:56541',
        'postgresql://postgres:postgres@127.0.0.1:56542/other',
        internalIdentity,
      ),
    ).toThrow(/not the approved disposable/u);
    expect(() =>
      assertDisposableTargetShape(
        'http://127.0.0.1:56541',
        'postgresql://postgres:postgres@127.0.0.1:56542/postgres?sslmode=disable',
        internalIdentity,
      ),
    ).toThrow(/not the approved disposable/u);
    expect(() =>
      assertDisposableTargetShape(
        'http://127.0.0.1:56541',
        'postgresql://postgres:postgres@127.0.0.1:56542/postgres',
        { ...internalIdentity, systemIdentifier: '' },
      ),
    ).toThrow(/not the approved disposable/u);
  });

  it('rejects a hosted API URL passed through the environment', () => {
    expect(guardWith({ RCSS_TEST_API_URL: 'https://abcdefgh.supabase.co' })).toThrow(
      /Refusing test target/u,
    );
  });

  it('rejects missing disposable identity before touching anything', () => {
    for (const key of TEST_KEYS) delete process.env[key];
    expect(() => requireDisposableE2ETarget()).toThrow(/not explicit; missing/u);
  });

  it('rejects internal endpoints when the internal profile is missing', () => {
    const values = { ...approvedEnv };
    values.RCSS_TEST_API_URL = 'http://127.0.0.1:56541';
    values.RCSS_TEST_DB_URL = 'postgresql://postgres:postgres@127.0.0.1:56542/postgres';
    values.RCSS_TEST_API_PORT = '56541';
    values.RCSS_TEST_DB_PORT = '56542';
    for (const [key, value] of Object.entries(values)) process.env[key] = value;
    delete process.env.RCSS_INTERNAL_TEST_PROFILE;
    expect(() => requireDisposableE2ETarget()).toThrow(/not the approved disposable/u);
  });

  it('does not fall back to the approved shared target when internal verification fails', () => {
    for (const [key, value] of Object.entries(approvedEnv)) process.env[key] = value;
    process.env.RCSS_INTERNAL_TEST_PROFILE = '/nonexistent/4e-internal-target.json';
    expect(() => requireDisposableE2ETarget()).toThrow();
  });

  it('rejects an incorrect project or workdir', () => {
    expect(guardWith({ RCSS_TEST_WORKDIR: process.cwd() })).toThrow(/workdir is not the approved/u);
    expect(guardWith({ RCSS_TEST_PROJECT_ID: 'remote-shop-control-system' })).toThrow(
      /project identity/u,
    );
  });

  it('rejects a mismatched identity (marker or system identifier)', () => {
    // The working cluster's identity with the approved marker scheme: the marker no longer
    // matches the pinned project identity.
    expect(guardWith({ RCSS_TEST_DB_SYSTEM_IDENTIFIER: '7699070262237757477' })).toThrow(/marker/u);
    expect(
      guardWith({
        RCSS_TEST_DISPOSABLE_MARKER:
          'RCSS-DISPOSABLE:remote-shop-control-system:7699070262237757477',
      }),
    ).toThrow(/marker/u);
    expect(guardWith({ RCSS_TEST_DB_SYSTEM_IDENTIFIER: 'not-an-identifier' })).toThrow(
      /malformed/u,
    );
  });
});
