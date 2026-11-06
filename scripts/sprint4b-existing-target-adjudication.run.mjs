import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  APPROVED_SPRINT4_TARGET,
  observeSprint4BPreMigrationTarget,
  observeSprint4BSourceState,
} from './sprint4-test-target-identity.mjs';
import {
  assertBaselineInvariant,
  rehearsalCreationSourceBinding,
} from './sprint4b-rehearsal-create.run.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const RECEIPT_SHA256 = '89a320ac213c67b1086cbe53e45beeebfa81ef53e706c57d794a00d0e00b0895';
const CREATOR_LOG_SHA256 = '3461875158d3e9047ac8b07848ba913697803c115ff90ed290e0438e3e57aa4a';
const EXPECTED_CAPABILITY = 'cac75e98ca517aee59f5526481737fde14b002ea04161fa7d3e7d138db6181b8';
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const fail = (message) => {
  throw new Error(`Refusing Sprint 4B existing-target adjudication: ${message}.`);
};

function readOwnerOnlyEvidence(path, expectedSha256) {
  if (!isAbsolute(path) || !existsSync(path)) fail('external prior evidence is missing');
  const canonicalPath = resolve(path);
  const fromRepo = relative(ROOT, canonicalPath);
  if (fromRepo === '' || (!fromRepo.startsWith(`..${sep}`) && fromRepo !== '..'))
    fail('prior evidence must remain outside the repository');
  const stat = lstatSync(canonicalPath);
  if (
    !stat.isFile() ||
    stat.isSymbolicLink() ||
    (stat.mode & 0o077) !== 0 ||
    realpathSync(canonicalPath) !== canonicalPath
  )
    fail('prior evidence must be owner-only and non-symlinked');
  const bytes = readFileSync(canonicalPath);
  if (hash(bytes) !== expectedSha256)
    fail('prior evidence SHA-256 differs from its preserved value');
  return { path: canonicalPath, sha256: expectedSha256, bytes };
}

function validateDatabaseAcl(target) {
  const grants = target.databaseAcl;
  if (target.databaseOwner !== 'postgres')
    fail('rehearsal database owner is not the approved creator role');
  const allowedGrantees = new Set(['postgres', 'luna_s4_test_executor']);
  if (grants.some((grant) => !allowedGrantees.has(grant.grantee)))
    fail('rehearsal database ACL contains an unapproved role grant');
  const executor = grants.filter((grant) => grant.grantee === 'luna_s4_test_executor');
  if (executor.length !== 1 || executor[0].privilege !== 'CONNECT' || executor[0].grantable)
    fail('rehearsal database ACL is not limited to executor CONNECT');
  const blocked = new Set(['PUBLIC', 'anon', 'authenticated', 'service_role', 'supabase_admin']);
  if (grants.some((grant) => blocked.has(grant.grantee) && grant.privilege === 'CONNECT'))
    fail('a blocked role retains rehearsal database CONNECT');
}

export function validateExistingTargetAdjudication({ partial, target, baseline, capability }) {
  if (
    partial?.status !== 'REHEARSAL_DATABASE_PARTIALLY_CREATED' ||
    partial.database !== 'luna_s4_independent_ledger185_4b_rehearsal1' ||
    Number(partial.observedOid) !== 24123 ||
    partial.marker !==
      'RCSS-DISPOSABLE:LUNA-SPRINT4-REHEARSAL:luna_s4_independent_ledger185_4b_rehearsal1' ||
    target?.database !== partial.database ||
    Number(target?.databaseOid) !== Number(partial.observedOid) ||
    target?.disposableMarker !== partial.marker
  )
    fail('historical partial receipt does not identify the one adjudication target');
  if (
    baseline.systemIdentifier !== APPROVED_SPRINT4_TARGET.systemIdentifier ||
    baseline.sourceDatabase !== 'luna_s4_independent_ledger185_20261104' ||
    Number(baseline.sourceOid) !== 16675 ||
    Number(baseline.ledgerCount) !== 185 ||
    baseline.ledgerHead !== '20261106220000' ||
    baseline.rehearsalTargetExists !== true ||
    baseline.serverReady !== true ||
    baseline.databaseIsTemplate !== false ||
    baseline.executorExists !== true ||
    baseline.executorCanConnect !== true ||
    !Array.isArray(baseline.extensions) ||
    !Array.isArray(baseline.databaseSettings) ||
    !Number.isSafeInteger(Number(baseline.databaseSizeBytes)) ||
    Number(baseline.databaseSizeBytes) <= 0
  )
    fail('protected source baseline differs from its accepted identity');
  assertBaselineInvariant(partial.baselineAfter, baseline);
  if (
    capability?.fingerprint !== EXPECTED_CAPABILITY ||
    capability?.target?.database !== baseline.sourceDatabase ||
    Number(capability?.target?.databaseOid) !== 16675
  )
    fail('protected source capability observation differs from the accepted digest and target');
  if (
    JSON.stringify(target.extensions) !== JSON.stringify(baseline.extensions) ||
    JSON.stringify(target.databaseSettings) !== JSON.stringify(baseline.databaseSettings)
  )
    fail('rehearsal extensions or settings differ from the protected source template');
  validateDatabaseAcl(target);
  return {
    baselineInvariant: 'MATCH',
    targetTemplateState: 'MATCH',
    restrictedDatabaseAcl: 'MATCH',
    migrationApplied: false,
  };
}

function ownerOnlyExternalDirectory(path) {
  if (!isAbsolute(path)) fail('evidence output directory must be absolute');
  const resolved = resolve(path);
  const fromRepo = relative(ROOT, resolved);
  if (fromRepo === '' || (!fromRepo.startsWith(`..${sep}`) && fromRepo !== '..'))
    fail('evidence output must be outside the repository');
  const stat = lstatSync(resolved);
  if (
    !stat.isDirectory() ||
    stat.isSymbolicLink() ||
    (stat.mode & 0o077) !== 0 ||
    realpathSync(resolved) !== resolved
  )
    fail('evidence output directory must be owner-only and non-symlinked');
  return resolved;
}

export function adjudicateExistingRehearsalTarget({
  sourceManifestPath,
  partialReceiptPath,
  creatorLogPath,
  evidenceOutputPath,
  readFile = readFileSync,
  execFile = execFileSync,
}) {
  const receipt = readOwnerOnlyEvidence(partialReceiptPath, RECEIPT_SHA256);
  const creatorLog = readOwnerOnlyEvidence(creatorLogPath, CREATOR_LOG_SHA256);
  const partial = JSON.parse(receipt.bytes.toString('utf8'));
  const sourceManifestBytes = readFile(sourceManifestPath);
  const sourceManifestSha256 = hash(sourceManifestBytes);
  if (sourceManifestSha256 !== '8bf7b213ed00e9d1d18373b7ba14a11327b464947533f0f4e8d3452f14b8af52')
    fail('accepted source manifest hash changed');

  const live = observeSprint4BPreMigrationTarget(sourceManifestPath, { readFile, execFile });
  const sourceState = observeSprint4BSourceState(sourceManifestPath, { readFile, execFile });
  const sourceBaseline = sourceState.observed;
  const capability = {
    fingerprint: sourceBaseline.financialCapabilityDigest,
    target: { database: sourceBaseline.sourceDatabase, databaseOid: sourceBaseline.sourceOid },
  };
  const validation = validateExistingTargetAdjudication({
    partial,
    target: live.observed,
    baseline: sourceBaseline,
    capability,
  });

  ownerOnlyExternalDirectory(dirname(evidenceOutputPath));
  const destination = resolve(evidenceOutputPath);
  if (destination !== evidenceOutputPath || existsSync(destination))
    fail('new adjudication evidence path must be canonical and unused');
  const sourceHashes = rehearsalCreationSourceBinding();
  const record = {
    kind: 'sprint4b-existing-rehearsal-target-adjudication-v1',
    status: 'EXISTING_REHEARSAL_TARGET_INDEPENDENTLY_OBSERVED_PENDING_REVIEW',
    observedAt: new Date().toISOString(),
    target: live.observed,
    source: sourceBaseline,
    sourceCapability: capability,
    authenticationEvidence: live.source.observed.authentication,
    historicalEvidence: {
      partialReceiptPath: receipt.path,
      partialReceiptSha256: receipt.sha256,
      creatorLogPath: creatorLog.path,
      creatorLogSha256: creatorLog.sha256,
    },
    sourceManifestSha256,
    sourceHashes,
    migrationSha256: createHash('sha256')
      .update(
        readFile(
          new URL(
            '../supabase/migrations/20261107010000_phase_2_sprint_4b_financial_performance.sql',
            import.meta.url,
          ),
        ),
      )
      .digest('hex'),
    observationSqlSha256: hash(Buffer.from(live.sql, 'utf8')),
    validation,
    reviewerVerdict: 'PENDING',
    databaseMutationsExecuted: false,
  };
  appendFileSync(destination, `${JSON.stringify(record, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
  return { evidencePath: destination, evidenceSha256: hash(readFile(destination)), record };
}

function main(args = process.argv.slice(2)) {
  if (args.length !== 5 || args[0] !== '--observe')
    fail(
      'only --observe <trusted-source-manifest> <preserved-partial-receipt> <preserved-creator-log> <new-external-evidence.json> is supported',
    );
  const result = adjudicateExistingRehearsalTarget({
    sourceManifestPath: args[1],
    partialReceiptPath: args[2],
    creatorLogPath: args[3],
    evidenceOutputPath: args[4],
  });
  process.stdout.write(`${JSON.stringify({ ...result, record: undefined }, null, 2)}\n`);
}

if (import.meta.url === `file://${process.argv[1]}`) main();
