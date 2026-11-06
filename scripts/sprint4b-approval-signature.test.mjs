import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import test from 'node:test';
import {
  APPROVAL_REPLAY_LIMITATION,
  APPROVAL_CLOCK_POLICY,
  approvalSigningBytes,
  buildApprovalPayload,
  canonicalTrustedKeyPath,
  targetIdentityFingerprint,
  validateTrustedKeyMetadata,
  verifyDetachedApprovalSignature,
} from './sprint4b-approval-signature.mjs';

const now = Date.parse('2026-11-05T12:00:00.000Z');

function signedApproval({ overrides = {}, keyPair = generateKeyPairSync('ed25519') } = {}) {
  const { privateKey, publicKey } = keyPair;
  const publicBytes = publicKey.export({ type: 'spki', format: 'pem' });
  const fingerprint = createHash('sha256')
    .update(publicKey.export({ type: 'spki', format: 'der' }))
    .digest('hex');
  const payload = buildApprovalPayload({
    gateCategory: 'FIXTURE_SETUP',
    executionAssignment: 'LUNA-SPRINT4B-FINAL-DATABASE-REHEARSAL',
    targetDatabase: 'luna_s4_independent_ledger185_4b_rehearsal1',
    targetOid: 19001,
    targetIdentityFingerprint: targetIdentityFingerprint({
      system: '7704190557767204898',
      oid: 19001,
    }),
    sourceHashes: { fixtureSetup: 'a'.repeat(64), golden: 'b'.repeat(64) },
    migrationSha256: 'c'.repeat(64),
    renderedFixtureSqlSha256: 'd'.repeat(64),
    issuedAt: '2026-11-05T11:55:00.000Z',
    expiresAt: '2026-11-05T12:05:00.000Z',
    nonce: 'nonce_unique_0123456789',
    reviewerIdentity: 'independent-reviewer@example.test',
    approverKeySha256: fingerprint,
  });
  const envelope = { ...payload, ...overrides };
  envelope.signature = sign(null, approvalSigningBytes(envelope), privateKey).toString('base64');
  return { envelope, publicBytes, payload, privateKey };
}

const expected = (envelope) =>
  Object.fromEntries(
    [
      'gateCategory',
      'executionAssignment',
      'targetDatabase',
      'targetOid',
      'targetIdentityFingerprint',
      'sourceHashes',
      'migrationSha256',
      'renderedFixtureSqlSha256',
    ].map((field) => [field, envelope[field]]),
  );

test('detached signature covers exact signed gate fields and verifies in its validity window', () => {
  const { envelope, publicBytes } = signedApproval();
  assert.equal(
    verifyDetachedApprovalSignature(envelope, publicBytes, expected(envelope), now).valid,
    true,
  );
  assert.equal(
    verifyDetachedApprovalSignature(envelope, publicBytes, expected(envelope), now)
      .replayProtection,
    'NOT_PROVIDED',
  );
  assert.match(APPROVAL_REPLAY_LIMITATION, /replay prevention is not claimed/u);
});

test('rejects wrong gate, target, source, migration, and rendered SQL bindings', () => {
  const { envelope, publicBytes } = signedApproval();
  for (const field of [
    'gateCategory',
    'targetDatabase',
    'migrationSha256',
    'renderedFixtureSqlSha256',
  ]) {
    assert.throws(
      () =>
        verifyDetachedApprovalSignature(
          envelope,
          publicBytes,
          { ...expected(envelope), [field]: 'wrong' },
          now,
        ),
      /authorized gate transition/u,
    );
  }
  assert.throws(
    () =>
      verifyDetachedApprovalSignature(
        envelope,
        publicBytes,
        { ...expected(envelope), sourceHashes: { fixtureSetup: '0'.repeat(64) } },
        now,
      ),
    /source hashes/u,
  );
  const changed = { ...envelope, targetDatabase: 'other' };
  assert.throws(
    () => verifyDetachedApprovalSignature(changed, publicBytes, undefined, now),
    /signature/u,
  );
});

test('rejects expired and future-issued envelopes', () => {
  const expired = signedApproval({
    overrides: { issuedAt: '2026-11-05T10:00:00.000Z', expiresAt: '2026-11-05T11:00:00.000Z' },
  });
  assert.throws(
    () => verifyDetachedApprovalSignature(expired.envelope, expired.publicBytes, undefined, now),
    /expired/u,
  );
  const future = signedApproval({
    overrides: { issuedAt: '2026-11-05T12:01:00.000Z', expiresAt: '2026-11-05T13:00:00.000Z' },
  });
  assert.throws(
    () => verifyDetachedApprovalSignature(future.envelope, future.publicBytes, undefined, now),
    /future-issued/u,
  );
});

test('approval validity is UTC and cannot exceed four hours', () => {
  const exactlyFourHours = signedApproval({
    overrides: {
      issuedAt: '2026-11-05T08:00:00.000Z',
      expiresAt: '2026-11-05T12:00:00.000Z',
    },
  });
  assert.equal(
    verifyDetachedApprovalSignature(
      exactlyFourHours.envelope,
      exactlyFourHours.publicBytes,
      undefined,
      Date.parse('2026-11-05T11:59:59.999Z'),
    ).valid,
    true,
  );
  const overFourHours = signedApproval({
    overrides: {
      issuedAt: '2026-11-05T08:00:00.000Z',
      expiresAt: '2026-11-05T12:00:00.001Z',
    },
  });
  assert.throws(
    () =>
      verifyDetachedApprovalSignature(
        overFourHours.envelope,
        overFourHours.publicBytes,
        undefined,
        now,
      ),
    /four hours/u,
  );
  assert.match(APPROVAL_CLOCK_POLICY, /zero clock skew/u);
  const zeroLength = signedApproval({
    overrides: {
      issuedAt: '2026-11-05T11:00:00.000Z',
      expiresAt: '2026-11-05T11:00:00.000Z',
    },
  });
  assert.throws(
    () =>
      verifyDetachedApprovalSignature(zeroLength.envelope, zeroLength.publicBytes, undefined, now),
    /validity window/u,
  );
});

test('rejects malformed signatures, nonce, fingerprints, and untrusted key types', () => {
  const { envelope, publicBytes } = signedApproval();
  assert.throws(
    () =>
      verifyDetachedApprovalSignature(
        { ...envelope, signature: '***' },
        publicBytes,
        undefined,
        now,
      ),
    /signature/u,
  );
  assert.throws(
    () => verifyDetachedApprovalSignature({ ...envelope, nonce: '' }, publicBytes, undefined, now),
    /nonce/u,
  );
  assert.throws(
    () =>
      verifyDetachedApprovalSignature(
        { ...envelope, approverKeySha256: '0'.repeat(64) },
        publicBytes,
        undefined,
        now,
      ),
    /fingerprint/u,
  );
  const otherReviewer = generateKeyPairSync('ed25519');
  assert.throws(
    () =>
      verifyDetachedApprovalSignature(
        envelope,
        otherReviewer.publicKey.export({ type: 'spki', format: 'pem' }),
        undefined,
        now,
      ),
    /fingerprint/u,
  );
  const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
  assert.throws(
    () =>
      verifyDetachedApprovalSignature(
        envelope,
        rsa.publicKey.export({ type: 'spki', format: 'pem' }),
        undefined,
        now,
      ),
    /Ed25519/u,
  );
});

test('canonicalizes the macOS /etc symlink while rejecting caller-selected trust roots', () => {
  assert.equal(
    canonicalTrustedKeyPath('/private/etc'),
    '/private/etc/avyl/luna-sprint4b-reviewer-ed25519.pub',
  );
  assert.equal(canonicalTrustedKeyPath('/etc'), '/etc/avyl/luna-sprint4b-reviewer-ed25519.pub');
  assert.throws(() => canonicalTrustedKeyPath('/tmp/untrusted'), /trust root/u);
  const stat = (type, uid = 0, mode = 0o755) => ({
    uid,
    mode,
    isDirectory: () => type === 'directory',
    isFile: () => type === 'file',
    isSymbolicLink: () => type === 'symlink',
  });
  const canonicalFile = '/private/etc/avyl/luna-sprint4b-reviewer-ed25519.pub';
  const metadata = {
    etcRealPath: '/private/etc',
    trustedDirectory: '/private/etc/avyl',
    canonicalFile,
    fileReal: canonicalFile,
    directoryStat: stat('directory'),
    parentStat: stat('directory'),
    keyStat: stat('file', 0, 0o644),
  };
  assert.doesNotThrow(() => validateTrustedKeyMetadata(metadata));
  assert.throws(
    () => validateTrustedKeyMetadata({ ...metadata, parentStat: stat('directory', 501) }),
    /parent/u,
  );
  assert.throws(
    () => validateTrustedKeyMetadata({ ...metadata, directoryStat: stat('directory', 0, 0o777) }),
    /directory/u,
  );
  assert.throws(
    () => validateTrustedKeyMetadata({ ...metadata, keyStat: stat('symlink') }),
    /non-symlink/u,
  );
  assert.throws(
    () => validateTrustedKeyMetadata({ ...metadata, keyStat: stat('file', 0, 0o666) }),
    /not group\/world writable/u,
  );
  assert.throws(
    () => validateTrustedKeyMetadata({ ...metadata, canonicalFile: '/tmp/attacker.pub' }),
    /outside/u,
  );
});
