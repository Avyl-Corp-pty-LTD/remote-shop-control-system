import { createHash, createPublicKey, verify } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const SPRINT4B_APPROVER_KEY_PATH = '/etc/avyl/luna-sprint4b-reviewer-ed25519.pub';
export const MAX_APPROVAL_VALIDITY_MS = 4 * 60 * 60 * 1000;
export const APPROVAL_CLOCK_POLICY =
  'UTC timestamps; zero clock skew is accepted. Reviewer may issue slightly before signing, but validity remains at most four hours from issuedAt.';
const TRUSTED_ETC_PATH = '/etc';
const TRUSTED_KEY_BASENAME = 'luna-sprint4b-reviewer-ed25519.pub';
const HEX_256 = /^[a-f0-9]{64}$/u;

function reject(message) {
  throw new Error(`Refusing Sprint 4B approval: ${message}.`);
}

function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object')
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stable(value[key])}`)
      .join(',')}}`;
  return JSON.stringify(value);
}

/** Produce the exact UTF-8 bytes an independent reviewer must sign. */
export function approvalSigningBytes(envelope) {
  if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope))
    reject('signed approval envelope must be an object');
  const payload = { ...envelope };
  delete payload.signature;
  return Buffer.from(stable(payload), 'utf8');
}

export function buildApprovalPayload({
  gateCategory,
  executionAssignment,
  targetDatabase,
  targetOid = null,
  targetIdentityFingerprint,
  sourceHashes,
  migrationSha256 = null,
  renderedFixtureSqlSha256 = null,
  issuedAt,
  expiresAt,
  nonce,
  reviewerIdentity,
  approverKeySha256,
}) {
  return {
    gateCategory,
    executionAssignment,
    targetDatabase,
    targetOid,
    targetIdentityFingerprint,
    sourceHashes,
    migrationSha256,
    renderedFixtureSqlSha256,
    issuedAt,
    expiresAt,
    nonce,
    reviewerIdentity,
    approverKeySha256,
  };
}

export function targetIdentityFingerprint(identity) {
  return createHash('sha256').update(stable(identity)).digest('hex');
}

export function approvalEnvelopeFingerprint(envelope) {
  return createHash('sha256')
    .update(approvalSigningBytes(envelope))
    .update('\0')
    .update(String(envelope?.signature ?? ''))
    .digest('hex');
}

export function approvalSourceHashMap(sourceBinding, extraHashes = {}) {
  if (!sourceBinding || typeof sourceBinding !== 'object' || Array.isArray(sourceBinding))
    reject('source binding object is required');
  const hashes = Object.fromEntries(
    Object.entries(sourceBinding).filter(
      ([key, value]) => key !== 'assignmentId' && HEX_256.test(value ?? ''),
    ),
  );
  return { ...hashes, ...extraHashes };
}

function validateEnvelope(envelope, expected, now = Date.now()) {
  const requiredStrings = [
    'gateCategory',
    'executionAssignment',
    'targetDatabase',
    'targetIdentityFingerprint',
    'reviewerIdentity',
    'nonce',
    'issuedAt',
    'expiresAt',
  ];
  for (const field of requiredStrings)
    if (typeof envelope?.[field] !== 'string' || envelope[field].trim() === '')
      reject(`approval ${field} is missing`);
  if (!HEX_256.test(envelope.targetIdentityFingerprint))
    reject('target identity fingerprint is malformed');
  if (!/^[A-Za-z0-9_-]{16,128}$/u.test(envelope.nonce))
    reject('approval nonce is missing or malformed');
  if (
    envelope.targetOid !== null &&
    (!Number.isSafeInteger(envelope.targetOid) || envelope.targetOid < 1)
  )
    reject('target OID must be a positive observed integer or null');
  const issued = Date.parse(envelope.issuedAt);
  const expires = Date.parse(envelope.expiresAt);
  const isCanonicalUtc = (value) => {
    const parsed = Date.parse(value);
    return (
      Number.isFinite(parsed) &&
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(value) &&
      new Date(parsed).toISOString() === value
    );
  };
  if (
    !isCanonicalUtc(envelope.issuedAt) ||
    !isCanonicalUtc(envelope.expiresAt) ||
    expires <= issued
  )
    reject('approval validity window is malformed');
  if (expires - issued > MAX_APPROVAL_VALIDITY_MS)
    reject('approval validity window exceeds four hours');
  if (issued > now) reject('approval is future-issued');
  if (expires <= now) reject('approval has expired');
  if (!envelope.sourceHashes || typeof envelope.sourceHashes !== 'object')
    reject('exact source hash map is required');
  for (const [name, digest] of Object.entries(envelope.sourceHashes))
    if (!name || typeof digest !== 'string' || !HEX_256.test(digest))
      reject('source hash map contains a malformed digest');
  for (const field of ['migrationSha256', 'renderedFixtureSqlSha256'])
    if (envelope[field] !== null && !HEX_256.test(envelope[field] ?? ''))
      reject(`${field} is malformed`);
  if (expected) {
    for (const field of [
      'gateCategory',
      'executionAssignment',
      'targetDatabase',
      'targetOid',
      'targetIdentityFingerprint',
      'migrationSha256',
      'renderedFixtureSqlSha256',
    ])
      if (Object.hasOwn(expected, field) && envelope[field] !== expected[field])
        reject(`approval ${field} differs from the authorized gate transition`);
    if (
      Object.hasOwn(expected, 'sourceHashes') &&
      stable(envelope.sourceHashes) !== stable(expected.sourceHashes)
    )
      reject('approval source hashes differ from the authorized source set');
  }
}

export function verifyDetachedApprovalSignature(
  envelope,
  publicKeyBytes,
  expected,
  now = Date.now(),
) {
  validateEnvelope(envelope, expected, now);
  if (
    typeof envelope.signature !== 'string' ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(envelope.signature)
  )
    reject('detached Ed25519 signature is missing or malformed');
  let key;
  try {
    key = createPublicKey(publicKeyBytes);
  } catch {
    reject('trusted reviewer public key cannot be parsed');
  }
  if (key.asymmetricKeyType !== 'ed25519') reject('review key must use Ed25519');
  const fingerprint = createHash('sha256')
    .update(key.export({ type: 'spki', format: 'der' }))
    .digest('hex');
  if (envelope.approverKeySha256 !== fingerprint)
    reject('approver key fingerprint differs from the trusted public key');
  const signature = Buffer.from(envelope.signature, 'base64');
  if (signature.length !== 64) reject('detached Ed25519 signature has the wrong length');
  if (!verify(null, approvalSigningBytes(envelope), key, signature))
    reject('detached signature does not cover this exact approval scope');
  return { valid: true, approverKeySha256: fingerprint, replayProtection: 'NOT_PROVIDED' };
}

export function canonicalTrustedKeyPath(etcRealPath) {
  // `/etc` is a platform alias on macOS. Trust the canonical `/etc` target,
  // then require the `avyl` directory itself to be a real directory below it.
  if (etcRealPath !== '/etc' && etcRealPath !== '/private/etc')
    reject('canonical system trust root is unexpected');
  return join(etcRealPath, 'avyl', TRUSTED_KEY_BASENAME);
}

export function validateTrustedKeyMetadata({
  etcRealPath,
  trustedDirectory,
  canonicalFile,
  fileReal,
  directoryStat,
  parentStat,
  keyStat,
}) {
  if (canonicalFile !== canonicalTrustedKeyPath(etcRealPath))
    reject('review key is outside the canonical system trust directory');
  if (trustedDirectory !== dirname(canonicalFile))
    reject('trusted key directory does not match its canonical location');
  if (!directoryStat?.isDirectory() || directoryStat.isSymbolicLink())
    reject('trusted key directory must be a non-symlink directory');
  if (directoryStat.uid !== 0 || (directoryStat.mode & 0o022) !== 0)
    reject('trusted key directory must be root-owned and not group/world writable');
  if (!parentStat?.isDirectory() || parentStat.uid !== 0 || (parentStat.mode & 0o022) !== 0)
    reject('canonical system trust parent must be root-owned and not group/world writable');
  if (!keyStat?.isFile() || keyStat.isSymbolicLink() || fileReal !== canonicalFile)
    reject('reviewer key must be a non-symlink regular file at the fixed trust path');
  if (keyStat.uid !== 0 || (keyStat.mode & 0o022) !== 0)
    reject('reviewer public key must be root-owned and not group/world writable');
}

function verifyTrustedKeyFile() {
  let etcReal;
  try {
    etcReal = realpathSync(TRUSTED_ETC_PATH);
  } catch {
    reject('system trust root cannot be resolved');
  }
  const canonicalFile = canonicalTrustedKeyPath(etcReal);
  const trustedDirectory = dirname(canonicalFile);
  const trustedParent = dirname(trustedDirectory);
  let directoryStat;
  let parentStat;
  let keyStat;
  let fileReal;
  try {
    directoryStat = lstatSync(trustedDirectory);
    parentStat = lstatSync(trustedParent);
    keyStat = lstatSync(canonicalFile);
    fileReal = realpathSync(canonicalFile);
  } catch {
    reject('root-managed reviewer key or trust directory is unavailable');
  }
  validateTrustedKeyMetadata({
    etcRealPath: etcReal,
    trustedDirectory,
    canonicalFile,
    fileReal,
    directoryStat,
    parentStat,
    keyStat,
  });
  return readFileSync(canonicalFile);
}

export function verifyTrustedSprint4BApproval(envelope, expected, now = Date.now()) {
  return verifyDetachedApprovalSignature(envelope, verifyTrustedKeyFile(), expected, now);
}

export const APPROVAL_REPLAY_LIMITATION =
  'No trusted durable nonce-consumption store is configured; signatures are time/scope bound but replay prevention is not claimed.';

// The human reviewer provisions the public key after independently verifying
// the fingerprint: install as root at /etc/avyl/luna-sprint4b-reviewer-ed25519.pub
// (macOS canonical path: /private/etc/avyl/...), owner root:wheel, mode 0644.
// Private key generation, storage, and signing remain entirely outside this tool.

if (import.meta.url === `file://${process.argv[1]}`) {
  const [mode, inputPath] = process.argv.slice(2);
  if (mode !== '--signing-payload' || !inputPath)
    reject('use --signing-payload <reviewer-prepared-envelope.json>');
  // This helper reads only a public approval draft, never key material.
  process.stdout.write(approvalSigningBytes(JSON.parse(readFileSync(inputPath, 'utf8'))));
}
