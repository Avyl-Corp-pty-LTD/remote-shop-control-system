import { createHash } from 'node:crypto';
import { lstatSync, realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyTrustedSprint4BApproval } from './sprint4b-approval-signature.mjs';
import { APPROVED_SPRINT4_TARGET } from './sprint4-test-target-identity.mjs';

const REPOSITORY_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const LOCAL_POLICY = 'LOCAL_REHEARSAL_APPROVED';
const REQUIRED_REVIEW_VERDICT = 'LOCAL REHEARSAL EXECUTION PATH APPROVED';
export const REQUIRED_EXECUTIVE_SCOPE_DIRECTION =
  'CEO authority; Senior Engineer direction; implementing engineer; independent reviewer. Local disposable Sprint 4B rehearsal only; no production, hosted, protected-baseline, shared-clone, or arbitrary-database execution.';
const REQUIRED_STOP_CONDITIONS = Object.freeze([
  'target_identity_mismatch',
  'source_hash_mismatch',
  'protected_database_or_baseline',
  'role_or_privilege_mismatch',
  'unexpected_sql_or_migration',
  'uncertain_commit',
  'postcondition_failure',
]);

const fail = (reason) => {
  throw new Error(`Refusing local Sprint 4B rehearsal: ${reason}.`);
};

function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object')
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stable(value[key])}`)
      .join(',')}}`;
  return JSON.stringify(value);
}

export function localExecutionConfirmation({
  gateCategory,
  targetDatabase,
  targetOid,
  scenarioId = null,
  phase = null,
  action = 'EXECUTE',
}) {
  if (!['EXECUTE', 'REVIEW'].includes(action)) fail('confirmation action is not allowlisted');
  const fixtureScope = scenarioId === null ? '' : ` ${scenarioId} ${phase}`;
  return `LOCAL REHEARSAL ${action} ${gateCategory}${fixtureScope} ${targetDatabase} OID=${targetOid ?? 'UNCREATED'}`;
}

export function localExecutionRecordSha256(record) {
  return createHash('sha256').update(stable(record)).digest('hex');
}

export function assertExternalLocalExecutionRecordPath(path) {
  if (typeof path !== 'string' || !isAbsolute(path))
    fail('execution record must use an absolute external file path');
  const destination = resolve(path);
  const fromRepo = relative(REPOSITORY_ROOT, destination);
  if (fromRepo === '' || (!fromRepo.startsWith(`..${sep}`) && fromRepo !== '..'))
    fail('execution record must be stored outside the repository');
  try {
    const stat = lstatSync(destination);
    if (
      !stat.isFile() ||
      stat.isSymbolicLink() ||
      (stat.mode & 0o077) !== 0 ||
      realpathSync(destination) !== destination
    )
      fail('execution record must be an owner-only regular file without symlinks');
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Refusing local Sprint 4B')) throw error;
    fail('owner-only external execution record is unavailable');
  }
  return destination;
}

export function validateLocalRehearsalApproval(
  record,
  {
    expected,
    sourceManifestSha256,
    evidenceDirectory,
    operatorConfirmation,
    scenarioId = null,
    phase = null,
    confirmationAction = 'EXECUTE',
  },
) {
  if (!record || typeof record !== 'object' || Array.isArray(record))
    fail('written execution record is required');
  if (record.executionPolicy !== LOCAL_POLICY)
    fail('execution policy must be LOCAL_REHEARSAL_APPROVED');
  if (record.independentReviewerVerdict !== REQUIRED_REVIEW_VERDICT)
    fail('independent reviewer verdict is missing or has not approved this execution path');
  if (typeof record.reviewerIdentity !== 'string' || !record.reviewerIdentity.trim())
    fail('independent reviewer identity is required');
  if (record.executiveScopeDirection !== REQUIRED_EXECUTIVE_SCOPE_DIRECTION)
    fail('executive scope direction must limit authority to the exact local disposable rehearsal');
  if (record.assignmentIdentifier !== expected.executionAssignment)
    fail('assignment identifier differs from the reviewed execution assignment');
  if (record.gateCategory !== expected.gateCategory)
    fail('execution record does not authorize this exact gate');
  if (
    !record.approvalId ||
    typeof record.approvalId !== 'string' ||
    !record.approver ||
    !record.approvedAt
  )
    fail('named human execution authorization record is required');

  const allowedStages = new Set([
    'REHEARSAL_DATABASE_CREATE',
    'MIGRATION_APPLY',
    'FIXTURE_IDENTITY_SETUP',
    'FIXTURE_CANONICAL_EVENTS',
    'FIXTURE_AUTHORIZATION_IDENTITIES',
    'FINANCIAL_READER_EXECUTION',
  ]);
  if (
    !Array.isArray(record.permittedExecutionStages) ||
    record.permittedExecutionStages.length === 0 ||
    record.permittedExecutionStages.some((stage) => !allowedStages.has(stage)) ||
    !record.permittedExecutionStages.includes(expected.gateCategory)
  )
    fail('permitted execution stages must include only the fixed Sprint 4B local gates');
  if (
    expected.targetOid === null &&
    (record.permittedExecutionStages.length !== 1 ||
      record.permittedExecutionStages[0] !== 'REHEARSAL_DATABASE_CREATE')
  )
    fail('creation authorization cannot pre-authorize later stages before the new OID is observed');

  const target = record.target;
  if (!target || typeof target !== 'object' || Array.isArray(target))
    fail('exact target identity is required in the written record');
  const requiredTarget = {
    containerId: APPROVED_SPRINT4_TARGET.containerId,
    systemIdentifier: APPROVED_SPRINT4_TARGET.systemIdentifier,
    database: expected.targetDatabase,
    databaseOid: expected.targetOid,
    identityFingerprint: expected.targetIdentityFingerprint,
  };
  for (const [key, value] of Object.entries(requiredTarget))
    if (target[key] !== value) fail(`record target ${key} differs from the pinned gate target`);
  if (
    record.sourceManifestSha256 !== sourceManifestSha256 ||
    !/^[a-f0-9]{64}$/u.test(record.sourceManifestSha256 ?? '')
  )
    fail('source manifest SHA-256 differs from the supplied trusted manifest');
  if (record.migrationSha256 !== expected.migrationSha256)
    fail('migration SHA-256 differs from the approved source');
  if (stable(record.sourceHashes) !== stable(expected.sourceHashes))
    fail('relevant script hashes differ from the reviewed source set');
  if (stable(record.approvalScope) !== stable(expected))
    fail('recorded approval scope differs from the exact gate contract');

  if (!Array.isArray(record.stopConditions)) fail('explicit stop conditions are required');
  for (const condition of REQUIRED_STOP_CONDITIONS)
    if (!record.stopConditions.includes(condition))
      fail(`required stop condition is missing: ${condition}`);

  if (
    typeof evidenceDirectory !== 'string' ||
    !isAbsolute(evidenceDirectory) ||
    !isAbsolute(record.evidenceDirectory) ||
    resolve(record.evidenceDirectory) !== resolve(evidenceDirectory)
  )
    fail('evidence directory must match the exact external execution directory');
  const fromRepo = relative(REPOSITORY_ROOT, resolve(evidenceDirectory));
  if (fromRepo === '' || (!fromRepo.startsWith(`..${sep}`) && fromRepo !== '..'))
    fail('execution evidence must be stored outside the repository');
  try {
    const directoryStat = lstatSync(evidenceDirectory);
    if (
      !directoryStat.isDirectory() ||
      directoryStat.isSymbolicLink() ||
      (directoryStat.mode & 0o077) !== 0 ||
      realpathSync(evidenceDirectory) !== resolve(evidenceDirectory)
    )
      fail('evidence directory must be an owner-only real directory without symlinks');
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Refusing local Sprint 4B')) throw error;
    fail('owner-only external evidence directory is unavailable');
  }

  const exactConfirmation = localExecutionConfirmation({
    gateCategory: expected.gateCategory,
    targetDatabase: expected.targetDatabase,
    targetOid: expected.targetOid,
    scenarioId,
    phase,
    action: confirmationAction,
  });
  if (operatorConfirmation !== exactConfirmation)
    fail(`separate human confirmation must exactly equal: ${exactConfirmation}`);

  // This record is a written human process artifact, not a cryptographic
  // proof of independent review. All callers must still execute their live
  // identity, SQL, ACL, and financial postcondition checks after this gate.
  return { record, recordSha256: localExecutionRecordSha256(record), exactConfirmation };
}

export function verifySprint4BExecutionApproval(record, expected, localContext = null) {
  if (record?.executionPolicy === LOCAL_POLICY) {
    if (!localContext)
      fail('local execution context and separate operator confirmation are required');
    return validateLocalRehearsalApproval(record, { expected, ...localContext });
  }
  // Retain signed approvals for future use; the local rehearsal never needs
  // an installed signing key when its independently reviewed written record
  // and gate-specific human confirmation are supplied.
  if (!localContext) fail('signed gate also requires a separate human confirmation context');
  const exactConfirmation = localExecutionConfirmation({
    gateCategory: expected.gateCategory,
    targetDatabase: expected.targetDatabase,
    targetOid: expected.targetOid,
    scenarioId: localContext.scenarioId ?? null,
    phase: localContext.phase ?? null,
    action: localContext.confirmationAction ?? 'EXECUTE',
  });
  if (localContext.operatorConfirmation !== exactConfirmation)
    fail(`separate human confirmation must exactly equal: ${exactConfirmation}`);
  return { ...verifyTrustedSprint4BApproval(record, expected), exactConfirmation };
}

export const LOCAL_REHEARSAL_APPROVAL_POLICY = Object.freeze({
  executionPolicy: LOCAL_POLICY,
  requiredReviewerVerdict: REQUIRED_REVIEW_VERDICT,
  permittedStages: Object.freeze([
    'REHEARSAL_DATABASE_CREATE',
    'MIGRATION_APPLY',
    'FIXTURE_IDENTITY_SETUP',
    'FIXTURE_CANONICAL_EVENTS',
    'FIXTURE_AUTHORIZATION_IDENTITIES',
    'FINANCIAL_READER_EXECUTION',
  ]),
  requiredStopConditions: REQUIRED_STOP_CONDITIONS,
  cryptographicIndependentApprovalProof: false,
});

export function buildCreationRecordDraft({ sourceManifestSha256, evidenceDirectory }) {
  if (!/^[a-f0-9]{64}$/u.test(sourceManifestSha256 ?? ''))
    fail('trusted source manifest SHA-256 is malformed');
  if (typeof evidenceDirectory !== 'string' || !isAbsolute(evidenceDirectory))
    fail('an absolute external evidence directory is required for the draft');
  const destination = resolve(evidenceDirectory);
  const fromRepo = relative(REPOSITORY_ROOT, destination);
  if (fromRepo === '' || (!fromRepo.startsWith(`..${sep}`) && fromRepo !== '..'))
    fail('execution evidence must be stored outside the repository');
  const stat = lstatSync(destination);
  if (
    !stat.isDirectory() ||
    stat.isSymbolicLink() ||
    (stat.mode & 0o077) !== 0 ||
    realpathSync(destination) !== destination
  )
    fail('evidence directory must be an existing owner-only real directory without symlinks');
  return destination;
}

async function emitCreationRecordDraft(manifestPath, evidenceDirectory) {
  const [{ createHash }, { readFileSync }, identity, creator] = await Promise.all([
    import('node:crypto'),
    import('node:fs'),
    import('./sprint4-test-target-identity.mjs'),
    import('./sprint4b-rehearsal-create.run.mjs'),
  ]);
  if (!manifestPath || !isAbsolute(manifestPath))
    fail('absolute trusted source manifest path is required');
  const trusted = identity.observeSprint4TargetInContainer(manifestPath, {
    category: identity.APPROVED_TEST_CATEGORY,
  });
  const manifestBytes = readFileSync(manifestPath);
  const sourceManifestSha256 = createHash('sha256').update(manifestBytes).digest('hex');
  const evidence = buildCreationRecordDraft({ sourceManifestSha256, evidenceDirectory });
  const record = creator.buildRehearsalCreationRecordDraft(sourceManifestSha256);
  record.evidenceDirectory = evidence;
  process.stdout.write(
    `${JSON.stringify(
      {
        ...record,
        trustedSourceObserved: {
          database: trusted.manifest.database,
          databaseOid: trusted.manifest.databaseOid,
          ledgerCount: trusted.manifest.ledgerCount,
          ledgerHead: trusted.manifest.ledgerHead,
          manifestSha256: sourceManifestSha256,
        },
      },
      null,
      2,
    )}\n`,
  );
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  if (
    args.length === 4 &&
    args[0] === '--record-draft' &&
    args[1] === 'REHEARSAL_DATABASE_CREATE'
  ) {
    emitCreationRecordDraft(args[2], args[3]).catch((error) => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 1;
    });
  } else {
    process.stderr.write(
      'Usage: node scripts/sprint4b-local-rehearsal-approval.mjs --record-draft REHEARSAL_DATABASE_CREATE <trusted-ledger-185-manifest.json> <existing-owner-only-external-evidence-directory>\n',
    );
    process.exitCode = 2;
  }
}
