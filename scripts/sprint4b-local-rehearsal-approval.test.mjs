import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { buildRehearsalCreationRecordDraft } from './sprint4b-rehearsal-create.run.mjs';
import {
  localExecutionConfirmation,
  REQUIRED_EXECUTIVE_SCOPE_DIRECTION,
  validateLocalRehearsalApproval,
} from './sprint4b-local-rehearsal-approval.mjs';

const expected = {
  gateCategory: 'REHEARSAL_DATABASE_CREATE',
  executionAssignment: 'LUNA-SPRINT4B-REHEARSAL-DATABASE-CREATION',
  targetDatabase: 'luna_s4_independent_ledger185_4b_rehearsal1',
  targetOid: null,
  targetIdentityFingerprint: 'a'.repeat(64),
  sourceHashes: { creatorSha256: 'b'.repeat(64) },
  migrationSha256: 'c'.repeat(64),
};
const sourceManifestSha256 = 'd'.repeat(64);
const temporaryEvidenceDirectory = mkdtempSync(join(tmpdir(), 'luna-sprint4b-local-evidence-'));
const evidenceDirectory = realpathSync(temporaryEvidenceDirectory);
test.after(() => rmSync(temporaryEvidenceDirectory, { recursive: true, force: true }));
const record = () => ({
  executionPolicy: 'LOCAL_REHEARSAL_APPROVED',
  independentReviewerVerdict: 'LOCAL REHEARSAL EXECUTION PATH APPROVED',
  reviewerIdentity: 'independent reviewer',
  executiveScopeDirection: REQUIRED_EXECUTIVE_SCOPE_DIRECTION,
  assignmentIdentifier: expected.executionAssignment,
  gateCategory: expected.gateCategory,
  approvalId: 'review-record-1',
  approver: 'authorizing human',
  approvedAt: '2026-11-05T10:00:00.000Z',
  permittedExecutionStages: ['REHEARSAL_DATABASE_CREATE'],
  target: {
    containerId: '298647f492fd4e63a918e741a83434894b12ed42fe3072bcbfa00ff7e4cc387b',
    systemIdentifier: '7704190557767204898',
    database: expected.targetDatabase,
    databaseOid: null,
    identityFingerprint: expected.targetIdentityFingerprint,
  },
  sourceManifestSha256,
  migrationSha256: expected.migrationSha256,
  sourceHashes: structuredClone(expected.sourceHashes),
  approvalScope: structuredClone(expected),
  evidenceDirectory,
  stopConditions: [
    'target_identity_mismatch',
    'source_hash_mismatch',
    'protected_database_or_baseline',
    'role_or_privilege_mismatch',
    'unexpected_sql_or_migration',
    'uncertain_commit',
    'postcondition_failure',
  ],
});
const operatorConfirmation = localExecutionConfirmation(expected);
const context = () => ({
  expected,
  sourceManifestSha256,
  evidenceDirectory,
  operatorConfirmation,
});

test('accepts exact written record plus separate exact operator confirmation', () => {
  const result = validateLocalRehearsalApproval(record(), context());
  assert.match(result.recordSha256, /^[a-f0-9]{64}$/u);
  assert.equal(result.exactConfirmation, operatorConfirmation);
});

test('rejects a locally asserted flag when reviewer verdict is absent', () => {
  const changed = record();
  changed.executionPolicy = 'LOCAL_REHEARSAL_APPROVED';
  changed.independentReviewerVerdict = 'PENDING';
  assert.throws(() => validateLocalRehearsalApproval(changed, context()), /reviewer verdict/u);
});

test('rejects wrong gate, database, OID, target fingerprint, manifest and source hashes', () => {
  const mutations = [
    (value) => (value.gateCategory = 'MIGRATION_APPLY'),
    (value) => (value.target.database = 'other-db'),
    (value) => (value.target.databaseOid = 16675),
    (value) => (value.target.identityFingerprint = 'e'.repeat(64)),
    (value) => (value.sourceManifestSha256 = 'f'.repeat(64)),
    (value) => (value.sourceHashes.creatorSha256 = '0'.repeat(64)),
    (value) => (value.migrationSha256 = '1'.repeat(64)),
  ];
  for (const mutate of mutations) {
    const changed = record();
    mutate(changed);
    assert.throws(() => validateLocalRehearsalApproval(changed, context()));
  }
});

test('rejects unapproved stages, missing stop conditions and wrong evidence location', () => {
  const wrongStage = record();
  wrongStage.permittedExecutionStages = ['FINANCIAL_READER_EXECUTION'];
  assert.throws(() => validateLocalRehearsalApproval(wrongStage, context()), /execution stages/u);

  const missingStop = record();
  missingStop.stopConditions = ['target_identity_mismatch'];
  assert.throws(() => validateLocalRehearsalApproval(missingStop, context()), /stop condition/u);

  const wrongEvidence = record();
  wrongEvidence.evidenceDirectory = '/tmp/other';
  assert.throws(
    () => validateLocalRehearsalApproval(wrongEvidence, context()),
    /evidence directory/u,
  );
});

test('confirmation is gate and target specific', () => {
  assert.throws(
    () => validateLocalRehearsalApproval(record(), { ...context(), operatorConfirmation: 'yes' }),
    /separate human confirmation/u,
  );
});

test('creation record draft binds exact source scope but grants no approval', () => {
  const draft = buildRehearsalCreationRecordDraft(sourceManifestSha256);
  assert.equal(draft.draftStatus, 'INCOMPLETE_NOT_AUTHORIZED');
  assert.equal(draft.executionPolicy, 'LOCAL_REHEARSAL_APPROVED');
  assert.equal(draft.executiveScopeDirection, REQUIRED_EXECUTIVE_SCOPE_DIRECTION);
  assert.equal(draft.gateCategory, expected.gateCategory);
  assert.equal(draft.target.database, expected.targetDatabase);
  assert.equal(draft.target.databaseOid, null);
  assert.equal(draft.sourceManifestSha256, sourceManifestSha256);
  assert.equal(draft.approvalScope.targetOid, null);
  assert.equal(draft.approvalScope.targetIdentityFingerprint, draft.target.identityFingerprint);
  assert.equal(draft.approvalScope.migrationSha256, draft.migrationSha256);
  assert.equal(
    draft.operatorConfirmation,
    'LOCAL REHEARSAL EXECUTE REHEARSAL_DATABASE_CREATE luna_s4_independent_ledger185_4b_rehearsal1 OID=UNCREATED',
  );
  assert.equal(draft.cryptographicIndependentApprovalProof, false);
  for (const field of [
    'independentReviewerVerdict',
    'reviewerIdentity',
    'approvalId',
    'approver',
    'approvedAt',
  ])
    assert.equal(Object.hasOwn(draft, field), false, `${field} must remain human-supplied`);
  assert.deepEqual(draft.permittedExecutionStages, ['REHEARSAL_DATABASE_CREATE']);
});
