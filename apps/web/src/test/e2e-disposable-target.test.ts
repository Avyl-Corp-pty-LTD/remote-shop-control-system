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
