import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const FORBIDDEN_APPLICATION_INGRESS = [
  /\bcreateSignedUploadUrl\s*\(/u,
  /\buploadToSignedUrl\s*\(/u,
  /\bcreateSignedUrl(?:s)?\s*\(/u,
  /\btus-js-client\b/iu,
  /\btus\.Upload\s*\(/u,
  /\/upload\/resumable/u,
];

const ALLOWED_FINALIZER_SECRETS = new Set([
  'SUPABASE_URL',
  'SUPABASE_ANON_KEY',
  'SUPABASE_SERVICE_ROLE_KEY',
]);

export function validateHostedEvidenceInventory(inventory) {
  assert.equal(inventory?.s3Protocol?.enabled, false, 'hosted S3 protocol must be disabled');
  for (const capability of ['ingressRejected', 'readRejected', 'listRejected']) {
    assert.equal(
      inventory.s3Protocol[capability],
      true,
      `hosted S3 ${capability} behavior must be verified`,
    );
  }
  assert.deepEqual(
    inventory.storageCredentials,
    [],
    'no alternate Storage credentials may be provisioned',
  );
  assert.deepEqual(
    inventory.alternateIngress,
    [],
    'no alternate evidence ingress path may be provisioned',
  );
  assert.equal(inventory.signedUpload, false, 'signed upload URLs must remain disabled');
  assert.equal(inventory.tus, false, 'TUS/resumable ingress must remain disabled');
  for (const capability of [
    'ownerDirectGetWorks',
    'workerUploaderDirectGetWorks',
    'requiredListingWorks',
    'signedSingleDenied',
    'signedManyDenied',
    'revokedMemberDirectReadDenied',
    'revokedEvidenceDirectReadDenied',
    'preexistingCapabilityExpired',
  ]) {
    assert.equal(
      inventory.signedDownload?.[capability],
      true,
      `hosted signed-download ${capability} behavior must be verified`,
    );
  }
  assert.equal(
    inventory.functions.length,
    1,
    'the finalize-only function is the only privileged evidence path',
  );
  const [functionEntry] = inventory.functions;
  assert.equal(
    functionEntry.name,
    'finalize-evidence',
    'only the finalize-only Edge Function may receive the service key',
  );
  assert.deepEqual(
    [...functionEntry.secretNames].sort(),
    [...ALLOWED_FINALIZER_SECRETS].sort(),
    'finalizer environment must contain only the expected Supabase keys',
  );
  for (const entry of inventory.functions) {
    for (const secretName of entry.secretNames) {
      if (secretName === 'SUPABASE_SERVICE_ROLE_KEY') {
        assert.equal(
          entry.name,
          'finalize-evidence',
          'service role must not be exposed to another function',
        );
      }
    }
  }
  return true;
}

export function validateNoAlternateEvidenceIngress(sources) {
  for (const { path, source } of sources) {
    for (const pattern of FORBIDDEN_APPLICATION_INGRESS) {
      assert.equal(
        pattern.test(source),
        false,
        `application evidence ingress is not allowed in ${path}: ${pattern}`,
      );
    }
  }
  return true;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const filename = process.argv[2];
  if (!filename)
    throw new Error(
      'Usage: node scripts/evidence-activation-inventory.mjs <hosted-inventory.json>',
    );
  const inventory = JSON.parse(readFileSync(filename, 'utf8'));
  validateHostedEvidenceInventory(inventory);
  console.log('Hosted Evidence Foundation ingress/credential inventory is exact.');
}
